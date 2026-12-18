import { ApiError } from "./http";
import { safeStorageSegment, validateUploadFile } from "./file-upload";

export const WEBP_CONTENT_TYPE = "image/webp";
export const WEBP_QUALITY = 88;
export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_IMAGE_INPUT_BYTES = 20 * 1024 * 1024;
export const MAX_WEBP_OUTPUT_BYTES = MAX_IMAGE_INPUT_BYTES;

type InputFormat = "jpeg" | "png" | "webp" | "heic" | "tiff" | "bmp" | "avif";

export interface PreparedR2Upload {
  body: ArrayBuffer;
  r2Key: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  convertedImage: boolean;
}

const imageExtensions = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "bmp", "tif", "tiff"]);

function extensionOf(name: string) {
  return name.split(".").pop()?.toLowerCase() || "";
}

function webpName(name: string) {
  const base = (name || "image").replace(/\.[^/.]+$/, "").trim() || "image";
  return `${base}.webp`;
}

export function webpKey(key: string) {
  return `${key.replace(/\.[^/.]+$/, "")}.webp`;
}

export function hasWebpSignature(buffer: ArrayBuffer) {
  if (buffer.byteLength < 12) return false;
  const bytes = new Uint8Array(buffer);
  return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
}

function detectImageFormat(buffer: ArrayBuffer): InputFormat | null {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 12 && hasWebpSignature(buffer)) return "webp";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "bmp";
  if (bytes.length >= 4 && ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))) return "tiff";
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (["avif", "avis"].includes(brand)) return "avif";
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(brand)) return "heic";
  }
  return null;
}

function isImageCandidate(file: File, detected: InputFormat | null) {
  return Boolean(detected || file.type.toLowerCase().startsWith("image/") || imageExtensions.has(extensionOf(file.name)));
}

function writeU32(target: Uint8Array, offset: number, value: number) {
  new DataView(target.buffer).setUint32(offset, value, false);
}

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array) {
  const chunk = new Uint8Array(12 + data.length);
  writeU32(chunk, 0, data.length);
  chunk.set(new TextEncoder().encode(type), 4);
  chunk.set(data, 8);
  writeU32(chunk, 8 + data.length, crc32(chunk.slice(4, 8 + data.length)));
  return chunk;
}

async function bmpToPng(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 54) throw new ApiError(422, "INVALID_IMAGE_FILE", "The BMP image is truncated or invalid");
  const view = new DataView(buffer);
  const pixelOffset = view.getUint32(10, true);
  const dibSize = view.getUint32(14, true);
  const width = view.getInt32(18, true);
  const signedHeight = view.getInt32(22, true);
  const planes = view.getUint16(26, true);
  const bitsPerPixel = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  if (dibSize < 40 || width <= 0 || signedHeight === 0 || planes !== 1 || ![24, 32].includes(bitsPerPixel) || compression !== 0) {
    throw new ApiError(422, "UNSUPPORTED_BMP", "BMP images must use uncompressed 24-bit or 32-bit pixel data");
  }
  const height = Math.abs(signedHeight);
  const topDown = signedHeight < 0;
  const rowBytes = Math.ceil((width * bitsPerPixel) / 32) * 4;
  if (pixelOffset + rowBytes * height > bytes.length) throw new ApiError(422, "INVALID_IMAGE_FILE", "The BMP pixel data is incomplete");
  const scanlines = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const sourceY = topDown ? y : height - 1 - y;
    const sourceRow = pixelOffset + sourceY * rowBytes;
    const outputRow = y * (1 + width * 4);
    scanlines[outputRow] = 0;
    for (let x = 0; x < width; x++) {
      const source = sourceRow + x * (bitsPerPixel / 8);
      const output = outputRow + 1 + x * 4;
      scanlines[output] = bytes[source + 2] ?? 0;
      scanlines[output + 1] = bytes[source + 1] ?? 0;
      scanlines[output + 2] = bytes[source] ?? 0;
      scanlines[output + 3] = bitsPerPixel === 32 ? bytes[source + 3] ?? 255 : 255;
    }
  }
  const compressed = new Uint8Array(await new Response(new Blob([scanlines]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const header = new Uint8Array(13);
  writeU32(header, 0, width);
  writeU32(header, 4, height);
  header[8] = 8;
  header[9] = 6;
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [pngChunk("IHDR", header), pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array())];
  const total = signature.length + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const png = new Uint8Array(total);
  png.set(signature, 0);
  let offset = signature.length;
  for (const chunk of chunks) { png.set(chunk, offset); offset += chunk.length; }
  return png.buffer;
}

export async function convertImageToWebP(images: ImagesBinding, file: File): Promise<{ body: ArrayBuffer; fileName: string }> {
  if (!file || file.size <= 0) throw new ApiError(422, "EMPTY_FILE", "Please select an image file to upload");
  if (file.size > MAX_IMAGE_INPUT_BYTES) throw new ApiError(422, "FILE_TOO_LARGE", "Image files must be 20 MB or smaller");
  const original = await file.arrayBuffer();
  const format = detectImageFormat(original);
  if (!format) throw new ApiError(422, "INVALID_IMAGE_FILE", "Unsupported or invalid image. Supported formats: JPG, JPEG, PNG, HEIC, HEIF, BMP, TIFF and WebP");
  if (format === "webp") return { body: original, fileName: webpName(file.name) };
  const source = format === "bmp" ? await bmpToPng(original) : original;
  try {
    const info = await images.info(new Blob([source]).stream());
    if (!("width" in info) || !("height" in info)) {
      throw new ApiError(422, "INVALID_IMAGE_FILE", "The uploaded file is not a supported raster image");
    }
    const render = async (quality: number) => {
      const output = await images.input(new Blob([source]).stream())
        .output({ format: WEBP_CONTENT_TYPE, quality, anim: false });
      const body = await new Response(output.image()).arrayBuffer();
      if (output.contentType() !== WEBP_CONTENT_TYPE || !hasWebpSignature(body)) {
        throw new Error("Cloudflare Images returned invalid WebP data");
      }
      return body;
    };

    return { body: await render(WEBP_QUALITY), fileName: webpName(file.name) };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(422, "IMAGE_CONVERSION_FAILED", `Image conversion failed: ${error instanceof Error ? error.message : "invalid image data"}`);
  }
}

export async function prepareR2Upload(images: ImagesBinding, file: File, requestedKey: string): Promise<PreparedR2Upload> {
  const validated = await validateUploadFile(file);
  const original = validated.buffer;
  const safeName = safeStorageSegment(file.name);
  const safeKey = requestedKey.split("/").map(safeStorageSegment).join("/");
  if (validated.kind === "document" || validated.kind === "animated-image") {
    return { body: original, r2Key: safeKey, fileName: safeName, contentType: validated.contentType, sizeBytes: original.byteLength, convertedImage: validated.kind === "animated-image" };
  }
  const detected = detectImageFormat(original);
  if (!isImageCandidate(file, detected)) throw new ApiError(422, "INVALID_IMAGE_FILE", "Unsupported or invalid image file");
  if (detected === "webp") return { body: original, r2Key: webpKey(safeKey), fileName: webpName(safeName), contentType: WEBP_CONTENT_TYPE, sizeBytes: original.byteLength, convertedImage: true };
  if (!images?.info || !images?.input) {
    const originalKey = `${safeKey.replace(/\.[^/.]+$/, "")}.${validated.extension}`;
    return { body: original, r2Key: originalKey, fileName: safeName, contentType: validated.contentType, sizeBytes: original.byteLength, convertedImage: true };
  }
  const converted = await convertImageToWebP(images, file);
  if (converted.body.byteLength >= original.byteLength) {
    const originalKey = `${safeKey.replace(/\.[^/.]+$/, "")}.${validated.extension}`;
    return { body: original, r2Key: originalKey, fileName: safeName, contentType: validated.contentType, sizeBytes: original.byteLength, convertedImage: true };
  }
  return { body: converted.body, r2Key: webpKey(safeKey), fileName: converted.fileName, contentType: WEBP_CONTENT_TYPE, sizeBytes: converted.body.byteLength, convertedImage: true };
}
