import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { hasWebpSignature, MAX_WEBP_OUTPUT_BYTES, prepareR2Upload, WEBP_CONTENT_TYPE } from "./image-processing";

const transparentPng = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),
  (character) => character.charCodeAt(0),
);

function makeBmp(width: number, height = 1, noisy = false) {
  const rowBytes = Math.ceil((width * 24) / 32) * 4;
  const bytes = new Uint8Array(54 + rowBytes * height);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x42;
  bytes[1] = 0x4d;
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  if (noisy) {
    for (let offset = 54; offset < bytes.length; offset++) bytes[offset] = (offset * 73 + (offset >>> 3) * 151) & 0xff;
  }
  return bytes;
}

describe("central image upload processing", () => {
  it("produces real WebP bytes and WebP storage metadata", async () => {
    const upload = new File([transparentPng], "evidence.png", { type: "image/png" });
    const prepared = await prepareR2Upload(env.IMAGES, upload, "tasks/task-1/evidence.png");

    expect(prepared.convertedImage).toBe(true);
    expect(prepared.r2Key).toBe("tasks/task-1/evidence.webp");
    expect(prepared.fileName).toBe("evidence.webp");
    expect(prepared.contentType).toBe(WEBP_CONTENT_TYPE);
    expect(hasWebpSignature(prepared.body)).toBe(true);

    const info = await env.IMAGES.info(new Blob([prepared.body]).stream());
    expect(info.format).toBe("image/webp");
    expect(info.width).toBe(1);
    expect(info.height).toBe(1);
  });

  it("converts actual JPEG binary data to WebP", async () => {
    const jpegOutput = await env.IMAGES.input(new Blob([transparentPng]).stream())
      .output({ format: "image/jpeg", quality: 90 });
    const jpeg = await new Response(jpegOutput.image()).arrayBuffer();
    const upload = new File([jpeg], "site-photo.jpeg", { type: "image/jpeg" });
    const prepared = await prepareR2Upload(env.IMAGES, upload, "gallery/site-photo.jpeg");

    expect(prepared.r2Key).toBe("gallery/site-photo.webp");
    expect(prepared.contentType).toBe(WEBP_CONTENT_TYPE);
    expect(hasWebpSignature(prepared.body)).toBe(true);
  });

  it("converts BMP without upscaling or unnecessarily reducing technical imagery", async () => {
    const upload = new File([makeBmp(5000)], "plan.bmp", { type: "image/bmp" });
    const prepared = await prepareR2Upload(env.IMAGES, upload, "plans/plan.bmp");
    const info = await env.IMAGES.info(new Blob([prepared.body]).stream());

    expect(info.format).toBe("image/webp");
    expect(info.width).toBe(5000);
    expect(info.height).toBe(1);
  });

  it("optimizes complex images without forced low-quality recompression", async () => {
    const upload = new File([makeBmp(512, 512, true)], "complex.bmp", { type: "image/bmp" });
    const prepared = await prepareR2Upload(env.IMAGES, upload, "gallery/complex.bmp");

    expect(prepared.sizeBytes).toBeLessThan(upload.size);
    expect(prepared.sizeBytes).toBeLessThan(MAX_WEBP_OUTPUT_BYTES);
    expect(prepared.contentType).toBe(WEBP_CONTENT_TYPE);
    expect(hasWebpSignature(prepared.body)).toBe(true);
  });

  it("leaves non-image documents unchanged", async () => {
    const bytes = new TextEncoder().encode("%PDF-1.7 test");
    const upload = new File([bytes], "invoice.pdf", { type: "application/pdf" });
    const prepared = await prepareR2Upload(env.IMAGES, upload, "documents/invoice.pdf");

    expect(prepared.convertedImage).toBe(false);
    expect(prepared.r2Key).toBe("documents/invoice.pdf");
    expect(prepared.contentType).toBe("application/pdf");
    expect(new Uint8Array(prepared.body)).toEqual(bytes);
  });

  it("preserves animated GIF bytes and metadata", async () => {
    const bytes = new Uint8Array([...new TextEncoder().encode("GIF89a"), ...new Uint8Array(20)]);
    const prepared = await prepareR2Upload(env.IMAGES, new File([bytes], "progress.gif", { type: "image/gif" }), "gallery/progress.gif");
    expect(prepared.convertedImage).toBe(true);
    expect(prepared.contentType).toBe("image/gif");
    expect(new Uint8Array(prepared.body)).toEqual(bytes);
  });

  it("rejects invalid image data instead of storing the original", async () => {
    const upload = new File(["not an image"], "broken.jpg", { type: "image/jpeg" });
    await expect(prepareR2Upload(env.IMAGES, upload, "gallery/broken.jpg"))
      .rejects.toMatchObject({ status: 422, code: "INVALID_FILE_SIGNATURE" });
  });
});
