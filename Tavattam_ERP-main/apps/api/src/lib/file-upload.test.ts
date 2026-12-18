import { describe, expect, it } from "vitest";
import { safeStorageSegment, validateUploadFile } from "./file-upload";

describe("central upload validation", () => {
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const ftyp = (brand: string) => new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, ...new TextEncoder().encode(brand)]);

  it.each([
    ["photo.heic", "image/heic", ftyp("heic"), "static-image"],
    ["photo.heif", "image/heif", ftyp("mif1"), "static-image"],
    ["drawing.tiff", "image/tiff", new Uint8Array([0x49, 0x49, 0x2a, 0x00]), "static-image"],
    ["render.avif", "image/avif", ftyp("avif"), "static-image"],
    ["notes.txt", "text/plain", new TextEncoder().encode("site notes"), "document"],
    ["notes.rtf", "application/rtf", new TextEncoder().encode("{\\rtf1 notes}"), "document"],
    ["data.csv", "text/csv", new TextEncoder().encode("name,value\nA,1"), "document"],
    ...["docx", "xlsx", "pptx", "odt", "ods", "odp"].map((extension) => [`file.${extension}`, "application/zip", zip, "document"]),
    ...["doc", "xls", "ppt"].map((extension) => [`file.${extension}`, "application/octet-stream", ole, "document"]),
  ])("accepts signed %s uploads", async (name, type, bytes, kind) => {
    await expect(validateUploadFile(new File([bytes as unknown as BlobPart], name as string, { type: type as string }))).resolves.toMatchObject({ kind });
  });

  it("accepts supported document signatures without changing bytes", async () => {
    const bytes = new TextEncoder().encode("%PDF-1.7\nexample");
    const result = await validateUploadFile(new File([bytes], "drawing.pdf", { type: "application/pdf" }));
    expect(result.kind).toBe("document");
    expect(new Uint8Array(result.buffer)).toEqual(bytes);
  });

  it("preserves animated GIF uploads", async () => {
    const result = await validateUploadFile(new File(["GIF89a", new Uint8Array(20)], "progress.gif", { type: "image/gif" }));
    expect(result.kind).toBe("animated-image");
    expect(result.contentType).toBe("image/gif");
  });

  it("rejects executable content disguised as a document", async () => {
    const file = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0x00])], "report.pdf", { type: "application/pdf" });
    await expect(validateUploadFile(file)).rejects.toMatchObject({ code: "INVALID_FILE_SIGNATURE" });
  });

  it("rejects extension and MIME mismatches", async () => {
    const file = new File(["%PDF-1.7"], "report.pdf", { type: "image/jpeg" });
    await expect(validateUploadFile(file)).rejects.toMatchObject({ code: "FILE_TYPE_MISMATCH" });
  });

  it("sanitizes storage key segments", () => {
    expect(safeStorageSegment("../../ unsafe drawing (final).pdf")).toBe("unsafe-drawing-final-.pdf");
  });
});
