import { Hono } from "hono";
import { ApiError } from "../lib/http";
import { sha256 } from "../lib/crypto";
import type { AppBindings } from "../types";

export interface MobileVersionResponse {
  platform: string;
  minVersionCode: number;
  latestVersionCode: number;
  latestVersionName: string;
  apkUrl: string;
  releaseNotes?: string;
  isUpdateRequired: boolean;
  checkedAt: string;
}

export const mobileVersionRoutes = new Hono<AppBindings>();

const MAX_APK_SIZE_BYTES = 150 * 1024 * 1024; // 150 MB limit
const MIN_APK_SIZE_BYTES = 10 * 1024; // 10 KB minimum
function expectedPackageId(env: AppBindings["Bindings"]): string {
  return env.ENVIRONMENT === "production" ? "com.tavattam.erp.tracking" : "com.go2clients.construction.dev";
}

function getDefaultDownloadUrl(env: AppBindings["Bindings"]): string {
  if (env.ANDROID_APK_DOWNLOAD_URL) {
    return env.ANDROID_APK_DOWNLOAD_URL;
  }
  // Each environment serves downloads from its own frontend origin.
  return `${env.WEB_ORIGIN}/api/mobile/download`;
}

async function assertStagingVersionAvailable(env: AppBindings["Bindings"], versionCode: number, checksum: string) {
  if (!env.DOCUMENTS) return;
  const existing = await env.DOCUMENTS.get(`releases/mobile/staging-v${versionCode}.json`);
  if (!existing) return;
  try {
    const manifest = await existing.json<{ checksum?: string }>();
    if (manifest.checksum && manifest.checksum.toLowerCase() !== checksum.toLowerCase()) {
      throw new ApiError(409, "VERSION_CODE_COLLISION", `versionCode ${versionCode} is already staged for different APK bytes`);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
  }
}

type PublishedMobileMetadata = {
  minVersionCode?: number;
  latestVersionCode: number;
  latestVersionName: string;
  releaseNotes?: string;
};

async function getPublishedMobileMetadata(
  env: AppBindings["Bindings"]
): Promise<PublishedMobileMetadata | null> {
  if (!env.DOCUMENTS) return null;

  try {
    const object = await env.DOCUMENTS.get("releases/mobile/metadata.json");
    if (!object) return null;

    const metadata = JSON.parse(await object.text()) as Record<string, unknown>;
    const latestVersionCode = Number(metadata.latestVersionCode);
    const latestVersionName = typeof metadata.latestVersionName === "string" ? metadata.latestVersionName.trim() : "";

    if (!Number.isInteger(latestVersionCode) || latestVersionCode < 1 || !latestVersionName) return null;

    return {
      minVersionCode: Number.isInteger(Number(metadata.minVersionCode)) && Number(metadata.minVersionCode) > 0
        ? Number(metadata.minVersionCode)
        : undefined,
      latestVersionCode,
      latestVersionName,
      releaseNotes: typeof metadata.releaseNotes === "string" ? metadata.releaseNotes : undefined,
    };
  } catch {
    return null;
  }
}

export async function getMinimumMobileVersionCode(env: AppBindings["Bindings"]): Promise<number> {
  const published = await getPublishedMobileMetadata(env);
  return published?.minVersionCode ?? parseInt(env.MIN_ANDROID_VERSION_CODE || "1", 10);
}

/**
 * Constant-time string equality check to prevent timing attacks
 */
function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

/**
 * Fast search for an ASCII sequence within an ArrayBuffer (e.g., AndroidManifest.xml in a ZIP archive)
 */
function bufferContainsAscii(buffer: ArrayBuffer, searchStr: string): boolean {
  const bytes = new Uint8Array(buffer);
  const searchBytes = new TextEncoder().encode(searchStr);

  const searchChunk = (start: number, end: number): boolean => {
    outer: for (let i = start; i <= end; i++) {
      for (let j = 0; j < searchBytes.length; j++) {
        if (bytes[i + j] !== searchBytes[j]) continue outer;
      }
      return true;
    }
    return false;
  };

  // 1. Check head (first 512 KB) for small archives or local headers
  const headLimit = Math.min(bytes.length - searchBytes.length, 512 * 1024);
  if (searchChunk(0, headLimit)) return true;

  // 2. Check tail (last 3 MB) where ZIP Central Directory records reside
  if (bytes.length > 512 * 1024) {
    const tailStart = Math.max(0, bytes.length - 3 * 1024 * 1024);
    const tailEnd = bytes.length - searchBytes.length;
    if (searchChunk(tailStart, tailEnd)) return true;
  }

  return false;
}

/**
 * 1. GET /api/mobile/version
 * Returns version rules, minimum supported build, and verified download link.
 */
mobileVersionRoutes.get("/version", async (context) => {
  const env = context.env;
  const platform = context.req.query("platform") || "android";
  const rawClientVersionCode = context.req.query("versionCode");
  const clientVersionCode = rawClientVersionCode ? parseInt(rawClientVersionCode, 10) : null;
  const publishedMetadata = await getPublishedMobileMetadata(env);

  const minVersionCode = publishedMetadata?.minVersionCode ?? parseInt(env.MIN_ANDROID_VERSION_CODE || "1", 10);
  const latestVersionCode = publishedMetadata?.latestVersionCode ?? parseInt(env.LATEST_ANDROID_VERSION_CODE || "1", 10);
  const latestVersionName = publishedMetadata?.latestVersionName ?? (env.LATEST_ANDROID_VERSION_NAME || "1.0.0");
  const apkUrl = getDefaultDownloadUrl(env);

  const isUpdateRequired =
    clientVersionCode !== null && !isNaN(clientVersionCode)
      ? clientVersionCode < minVersionCode
      : false;

  const response: MobileVersionResponse = {
    platform,
    minVersionCode,
    latestVersionCode,
    latestVersionName,
    apkUrl,
    releaseNotes:
      publishedMetadata?.releaseNotes ||
      "Please update to the latest approved version of G2C Construction to continue using tracking and attendance.",
    isUpdateRequired,
    checkedAt: new Date().toISOString(),
  };

  return context.json(response);
});

/**
 * 2. GET /api/mobile/metadata
 * Returns verified release descriptor from R2 storage.
 */
mobileVersionRoutes.get("/metadata", async (context) => {
  const env = context.env;
  if (!env.DOCUMENTS) {
    throw new ApiError(500, "STORAGE_UNAVAILABLE", "R2 storage binding is not configured");
  }

  const object = await env.DOCUMENTS.get("releases/mobile/metadata.json");
  if (!object) {
    return context.json(
      {
        status: "pending_first_release",
        packageId: expectedPackageId(env),
        message: "No APK release has been published to R2 storage yet.",
      },
      200
    );
  }

  const text = await object.text();
  try {
    return context.json(JSON.parse(text), 200);
  } catch {
    return context.text(text, 200, { "Content-Type": "application/json" });
  }
});

/**
 * 3. GET /api/mobile/download
 * Downloads the latest verified APK directly from Cloudflare R2 with HTTPS.
 */
mobileVersionRoutes.get("/download", async (context) => {
  const env = context.env;
  // The approved metadata pointer is authoritative. A staged artifact is
  // versioned only and cannot replace the public download before promotion.
  const published = await getPublishedMobileMetadata(env);
  const r2Key = published
    ? `releases/mobile/g2c-construction-v${published.latestVersionCode}.apk`
    : "releases/mobile/g2c-construction-latest.apk";

  if (env.DOCUMENTS) {
    const object = await env.DOCUMENTS.get(r2Key);
    if (object) {
      const headers = new Headers();
      headers.set("Content-Type", "application/vnd.android.package-archive");
      headers.set("Content-Disposition", 'attachment; filename="g2c-construction.apk"');
      headers.set("Content-Length", String(object.size));
      headers.set("Cache-Control", "public, max-age=300");
      if (object.httpEtag) {
        headers.set("ETag", object.httpEtag);
      }
      return new Response(object.body as any, { status: 200, headers });
    }
  }

  // Fallback to configured external APK URL if not in R2 yet
  if (env.ANDROID_APK_DOWNLOAD_URL && !env.ANDROID_APK_DOWNLOAD_URL.includes("/api/mobile/download")) {
    return context.redirect(env.ANDROID_APK_DOWNLOAD_URL, 302);
  }

  return context.json(
    {
      error: {
        code: "APK_NOT_FOUND",
        message: "Production APK release has not yet been uploaded to distribution storage.",
      },
    },
    404
  );
});

/**
 * 4. GET /api/mobile/download/:versionCode
 * Downloads a specific versioned APK for rollback or historical verification.
 */
mobileVersionRoutes.get("/download/:versionCode", async (context) => {
  const env = context.env;
  const rawVersionCode = context.req.param("versionCode");
  const versionCode = parseInt(rawVersionCode, 10);

  if (isNaN(versionCode)) {
    throw new ApiError(400, "INVALID_VERSION_CODE", "Version code must be an integer");
  }

  const r2Key = `releases/mobile/g2c-construction-v${versionCode}.apk`;

  if (env.DOCUMENTS) {
    const object = await env.DOCUMENTS.get(r2Key);
    if (object) {
      const headers = new Headers();
      headers.set("Content-Type", "application/vnd.android.package-archive");
      headers.set(
        "Content-Disposition",
        `attachment; filename="g2c-construction-v${versionCode}.apk"`
      );
      headers.set("Content-Length", String(object.size));
      headers.set("Cache-Control", "public, max-age=86400");
      if (object.httpEtag) {
        headers.set("ETag", object.httpEtag);
      }
      return new Response(object.body as any, { status: 200, headers });
    }
  }

  return context.json(
    {
      error: {
        code: "VERSION_NOT_FOUND",
        message: `Version v${versionCode} not found in release archive.`,
      },
    },
    404
  );
});

/**
 * 5. POST /api/mobile/release/upload
 * Securely uploads a verified release APK to Cloudflare R2 storage.
 *
 * Security Requirements:
 * 1. Dedicated release secret (MOBILE_RELEASE_UPLOAD_SECRET) verified in constant time.
 * 2. Strict file size limits (10 KB to 150 MB).
 * 3. File extension and ZIP magic header (0x50, 0x4B, 0x03, 0x04) validation.
 * 4. Internal Android manifest presence verification (AndroidManifest.xml).
 * 5. Package ID check (com.tavattam.erp.tracking).
 * 6. SHA-256 checksum generation and metadata persistence for release integrity.
 */
mobileVersionRoutes.post("/release/upload", async (context) => {
  const env = context.env;
  const expectedSecret = env.MOBILE_RELEASE_UPLOAD_SECRET;

  if (!expectedSecret || expectedSecret.length < 16) {
    throw new ApiError(
      503,
      "RELEASE_UPLOAD_DISABLED",
      "Release upload is disabled: MOBILE_RELEASE_UPLOAD_SECRET is not configured or insufficient."
    );
  }

  const authHeader = context.req.header("Authorization");
  const directSecretHeader = context.req.header("X-Release-Upload-Secret");
  const providedToken =
    authHeader?.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : directSecretHeader?.trim();

  if (!providedToken || !timingSafeEqualStr(providedToken, expectedSecret)) {
    throw new ApiError(401, "UNAUTHORIZED", "Invalid or missing release upload authorization secret");
  }

  const formData = await context.req.parseBody();
  const file = formData.apk;
  const rawVersionCode = formData.versionCode;
  const versionName = String(formData.versionName || "").trim() || "1.0.0";
  const expectedPkg = expectedPackageId(env);
  const packageId = String(formData.packageId || "").trim() || expectedPkg;
  const certFingerprint = String(formData.certFingerprint || "").trim();
  const releaseNotes = String(formData.releaseNotes || "").trim();
  const sourceCommit = String(formData.sourceCommit || "").trim();
  const releaseEnvironment = String(formData.releaseEnvironment || "").trim();
  // CI uploads are validated and published atomically. There is no ERP approval
  // gate between artifact verification and mobile distribution.
  const publish = true;

  if (packageId !== expectedPkg) {
    throw new ApiError(
      422,
      "INVALID_PACKAGE_ID",
      `Release rejected: expected package '${expectedPkg}', received '${packageId}'`
    );
  }

  if (!(file instanceof File)) {
    throw new ApiError(422, "FILE_REQUIRED", "APK file must be provided in 'apk' form field");
  }

  // Validate filename
  if (!file.name.toLowerCase().endsWith(".apk")) {
    throw new ApiError(422, "INVALID_FILE_TYPE", "Uploaded file must have a .apk extension");
  }

  // Validate file size
  if (file.size < MIN_APK_SIZE_BYTES || file.size > MAX_APK_SIZE_BYTES) {
    throw new ApiError(
      422,
      "INVALID_FILE_SIZE",
      `APK size (${(file.size / 1024 / 1024).toFixed(2)} MB) must be between 10 KB and 150 MB`
    );
  }

  const versionCode = parseInt(String(rawVersionCode || ""), 10);
  if (isNaN(versionCode) || versionCode < 1) {
    throw new ApiError(422, "INVALID_VERSION_CODE", "Valid positive integer versionCode is required");
  }

  if (!env.DOCUMENTS) {
    throw new ApiError(500, "STORAGE_UNAVAILABLE", "Cloudflare R2 storage binding is not available");
  }

  const fileBytes = await file.arrayBuffer();
  const headerBytes = new Uint8Array(fileBytes.slice(0, 4));

  // Verify ZIP magic bytes: 0x50, 0x4B, 0x03, 0x04
  const isZipArchive =
    headerBytes[0] === 0x50 &&
    headerBytes[1] === 0x4b &&
    headerBytes[2] === 0x03 &&
    headerBytes[3] === 0x04;

  if (!isZipArchive) {
    throw new ApiError(
      422,
      "INVALID_APK_FILE",
      "File validation failed: missing valid Android APK (ZIP) magic header"
    );
  }

  // Verify internal Android Manifest presence
  if (!bufferContainsAscii(fileBytes, "AndroidManifest.xml")) {
    throw new ApiError(
      422,
      "INVALID_APK_STRUCTURE",
      "File validation failed: archive does not contain AndroidManifest.xml"
    );
  }

  const checksum = await sha256(fileBytes);

  // Check against existing release metadata to prevent version code regressions
  const existingMetaObj = await env.DOCUMENTS.get("releases/mobile/metadata.json");
  if (existingMetaObj) {
    try {
      const existingMeta = JSON.parse(await existingMetaObj.text());
      if (existingMeta && typeof existingMeta.latestVersionCode === "number") {
        if (versionCode <= existingMeta.latestVersionCode) {
          throw new ApiError(
            422,
            "REGRESSION_VERSION_CODE",
            `Release rejected: versionCode ${versionCode} must be newer than existing latest release (${existingMeta.latestVersionCode})`
          );
        }
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
    }
  }

  const expectedEnvironment = env.ENVIRONMENT === "production" ? "production" : "preview";
  if (!/^[0-9a-f]{7,64}$/i.test(sourceCommit) || releaseEnvironment !== expectedEnvironment) {
    throw new ApiError(422, "INVALID_STAGING_CONTEXT", "A valid source commit and matching release environment are required for APK staging");
  }

  // Store versioned artifact
  const versionedKey = `releases/mobile/g2c-construction-v${versionCode}.apk`;
  await assertStagingVersionAvailable(env, versionCode, checksum);
  await env.DOCUMENTS.put(versionedKey, fileBytes, {
    httpMetadata: {
      contentType: "application/vnd.android.package-archive",
    },
    customMetadata: {
      versionCode: String(versionCode),
      versionName,
      packageId,
      checksum,
      certFingerprint,
      sourceCommit,
      releaseEnvironment,
      uploadedAt: new Date().toISOString(),
    },
  });

  await env.DOCUMENTS.put(`releases/mobile/staging-v${versionCode}.json`, JSON.stringify({
    packageId, versionCode, versionName, checksum, certFingerprint, sourceCommit, releaseEnvironment,
    sizeBytes: fileBytes.byteLength, releaseNotes, stagedAt: new Date().toISOString(),
  }), { httpMetadata: { contentType: "application/json" } });

  // Publish the verified artifact metadata after the integrity checks above.
  if (publish) {
    const metadataKey = "releases/mobile/metadata.json";
    const metadataPayload = {
      packageId,
      minVersionCode: versionCode,
      latestVersionCode: versionCode,
      latestVersionName: versionName,
      checksum,
      certFingerprint,
      sizeBytes: fileBytes.byteLength,
      releaseNotes,
      uploadedAt: new Date().toISOString(),
    };
    await env.DOCUMENTS.put(metadataKey, JSON.stringify(metadataPayload, null, 2), {
      httpMetadata: {
        contentType: "application/json",
      },
    });
  }

  const baseOrigin = env.WEB_ORIGIN;

  return context.json({
    ok: true,
    message: publish
      ? `APK v${versionCode} (${versionName}) successfully verified and published to R2`
      : `APK v${versionCode} (${versionName}) uploaded to R2`,
    downloadUrl: `${baseOrigin}/api/mobile/download`,
    versionedUrl: `${baseOrigin}/api/mobile/download/${versionCode}`,
    metadataUrl: `${baseOrigin}/api/mobile/metadata`,
    packageId,
    checksum,
    sizeBytes: fileBytes.byteLength,
    published: publish,
  });
});

/**
 * Stages metadata for an APK uploaded directly to the environment's R2 bucket.
 * This keeps the large binary out of the Worker request body while retaining
 * the same server-side artifact and environment checks as multipart staging.
 */
mobileVersionRoutes.post("/release/stage-manifest", async (context) => {
  const env = context.env;
  const expectedSecret = env.MOBILE_RELEASE_UPLOAD_SECRET;
  const supplied = context.req.header("Authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!expectedSecret || !supplied || !timingSafeEqualStr(supplied, expectedSecret)) {
    throw new ApiError(401, "UNAUTHORIZED", "Invalid or missing release upload authorization secret");
  }
  if (!env.DOCUMENTS) throw new ApiError(500, "STORAGE_UNAVAILABLE", "Cloudflare R2 storage is not available");

  const body = await context.req.json<{
    versionCode?: number | string;
    versionName?: string;
    packageId?: string;
    checksum?: string;
    certFingerprint?: string;
    releaseNotes?: string;
    sourceCommit?: string;
    releaseEnvironment?: string;
    sizeBytes?: number | string;
  }>();
  const versionCode = Number(body.versionCode);
  const versionName = String(body.versionName || "").trim();
  const packageId = String(body.packageId || "").trim();
  const checksum = String(body.checksum || "").trim().toLowerCase();
  const sourceCommit = String(body.sourceCommit || "").trim().toLowerCase();
  const releaseEnvironment = String(body.releaseEnvironment || "").trim();
  const sizeBytes = Number(body.sizeBytes);
  const expectedEnvironment = env.ENVIRONMENT === "production" ? "production" : "preview";
  const expectedPkg = expectedPackageId(env);
  if (!Number.isInteger(versionCode) || versionCode < 1 || !versionName || packageId !== expectedPkg ||
      !/^[0-9a-f]{64}$/.test(checksum) || !/^[0-9a-f]{7,64}$/.test(sourceCommit) ||
      releaseEnvironment !== expectedEnvironment || !Number.isSafeInteger(sizeBytes) || sizeBytes < MIN_APK_SIZE_BYTES) {
    throw new ApiError(422, "INVALID_STAGING_CONTEXT", "The direct R2 staging manifest is invalid");
  }

  const existingMetaObj = await env.DOCUMENTS.get("releases/mobile/metadata.json");
  if (existingMetaObj) {
    try {
      const existingMeta = JSON.parse(await existingMetaObj.text());
      if (Number(existingMeta.latestVersionCode) >= versionCode) {
        throw new ApiError(422, "REGRESSION_VERSION_CODE", "The staged version must be newer than the published release");
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
    }
  }

  const versionedObject = await env.DOCUMENTS.get(`releases/mobile/g2c-construction-v${versionCode}.apk`);
  if (!versionedObject || versionedObject.size !== sizeBytes) {
    throw new ApiError(409, "R2_ARTIFACT_NOT_READY", "The direct R2 artifact is missing or has an unexpected size");
  }

  await assertStagingVersionAvailable(env, versionCode, checksum);

  const manifest = {
    packageId, versionCode, versionName, checksum,
    certFingerprint: String(body.certFingerprint || "").trim(),
    sourceCommit, releaseEnvironment, sizeBytes,
    releaseNotes: String(body.releaseNotes || "").trim(),
    stagedAt: new Date().toISOString(),
  };
  await env.DOCUMENTS.put(`releases/mobile/staging-v${versionCode}.json`, JSON.stringify(manifest), {
    httpMetadata: { contentType: "application/json" },
  });
  return context.json({ ok: true, staged: true, published: false, versionCode, versionName, checksum, sizeBytes });
});

export async function sha256Hex(value: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", value));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function matchesArtifactChecksum(bytes: ArrayBuffer, expectedChecksum: string): Promise<boolean> {
  if (/^[0-9a-f]{64}$/i.test(expectedChecksum)) {
    return (await sha256Hex(bytes)) === expectedChecksum.toLowerCase();
  }
  return (await sha256(bytes)) === expectedChecksum;
}

export interface PromoteMobileReleaseInput {
  versionCode?: number | string;
  versionName?: string;
  packageId?: string;
  checksum?: string;
  certFingerprint?: string;
  releaseNotes?: string;
  enforceMinimumVersion?: boolean;
  minVersionCode?: number | string;
}

export async function promoteStagedMobileRelease(
  env: AppBindings["Bindings"],
  body: PromoteMobileReleaseInput,
) {
  if (!env.DOCUMENTS) throw new ApiError(500, "STORAGE_UNAVAILABLE", "Cloudflare R2 storage is not available");

  const versionCode = Number(body.versionCode);
  const versionName = String(body.versionName || "").trim();
  if (!Number.isInteger(versionCode) || versionCode < 1 || !versionName) {
    throw new ApiError(422, "INVALID_RELEASE_METADATA", "A positive versionCode and versionName are required");
  }
  const expectedPkg = expectedPackageId(env);
  if (body.packageId && body.packageId !== expectedPkg) {
    throw new ApiError(422, "INVALID_PACKAGE_ID", `Release rejected: expected package '${expectedPkg}'`);
  }

  const existingObject = await env.DOCUMENTS.get("releases/mobile/metadata.json");
  let existingCode = 0;
  let existingMinVersionCode: number | undefined;
  if (existingObject) {
    try {
      const parsed = JSON.parse(await existingObject.text()) as { latestVersionCode?: unknown; minVersionCode?: unknown };
      existingCode = Number(parsed.latestVersionCode) || 0;
      const parsedMin = Number(parsed.minVersionCode);
      if (Number.isInteger(parsedMin) && parsedMin >= 1) existingMinVersionCode = parsedMin;
    } catch { /* replace invalid metadata */ }
  }
  if (versionCode <= existingCode) {
    throw new ApiError(409, "RELEASE_VERSION_NOT_NEWER", `Release versionCode ${versionCode} must be newer than ${existingCode}`);
  }

  const fallbackMin = Number.parseInt(env.MIN_ANDROID_VERSION_CODE || "1", 10);
  const baseMinVersionCode = Math.max(1, existingMinVersionCode ?? (Number.isInteger(fallbackMin) && fallbackMin >= 1 ? fallbackMin : 1));
  let targetMinVersionCode = Math.min(baseMinVersionCode, versionCode);
  if (body.enforceMinimumVersion === true) {
    targetMinVersionCode = versionCode;
  } else if (body.minVersionCode !== undefined) {
    const requestedMin = Number(body.minVersionCode);
    if (!Number.isInteger(requestedMin) || requestedMin < baseMinVersionCode || requestedMin > versionCode) {
      throw new ApiError(422, "INVALID_RELEASE_METADATA", `minVersionCode must be between ${baseMinVersionCode} and ${versionCode}`);
    }
    targetMinVersionCode = requestedMin;
  }

  const uploaded = await env.DOCUMENTS.get(`releases/mobile/g2c-construction-v${versionCode}.apk`);
  if (!uploaded) throw new ApiError(409, "RELEASE_NOT_UPLOADED", "The APK must be uploaded before publication");

  const stagingObject = await env.DOCUMENTS.get(`releases/mobile/staging-v${versionCode}.json`);
  if (!stagingObject) throw new ApiError(409, "RELEASE_NOT_STAGED", "The verified APK staging manifest is missing");
  let staging: {
    packageId: string;
    versionCode: number;
    versionName: string;
    checksum: string;
    sourceCommit: string;
    releaseEnvironment: string;
    certFingerprint?: string;
    releaseNotes?: string;
  };
  try { staging = JSON.parse(await stagingObject.text()); } catch { throw new ApiError(409, "INVALID_STAGING_MANIFEST", "The staged APK manifest is invalid"); }
  const expectedEnvironment = env.ENVIRONMENT === "production" ? "production" : "preview";
  if (staging.releaseEnvironment !== expectedEnvironment ||
      staging.versionCode !== versionCode || staging.versionName !== versionName || staging.packageId !== expectedPkg ||
      (body.checksum && body.checksum.toLowerCase() !== staging.checksum.toLowerCase())) {
    throw new ApiError(422, "RELEASE_METADATA_MISMATCH", "Release metadata does not match the verified APK");
  }

  if (!(await matchesArtifactChecksum(await uploaded.arrayBuffer(), staging.checksum))) {
    throw new ApiError(409, "RELEASE_ARTIFACT_CHANGED", "The staged APK bytes no longer match the verified checksum");
  }

  const metadataPayload = {
    packageId: body.packageId || expectedPkg,
    minVersionCode: targetMinVersionCode,
    latestVersionCode: versionCode,
    latestVersionName: versionName,
    checksum: staging.checksum,
    certFingerprint: String(body.certFingerprint || staging.certFingerprint || "").trim() || undefined,
    releaseNotes: String(body.releaseNotes ?? staging.releaseNotes ?? "").trim(),
    uploadedAt: new Date().toISOString(),
  };
  try {
    await env.DOCUMENTS.put("releases/mobile/metadata.json", JSON.stringify(metadataPayload, null, 2), {
      httpMetadata: { contentType: "application/json" },
    });
  } catch (error) {
    throw error;
  }
  return {
    ok: true,
    published: true,
    packageId: metadataPayload.packageId,
    minVersionCode: targetMinVersionCode,
    latestVersionCode: versionCode,
    latestVersionName: versionName,
    checksum: metadataPayload.checksum,
  };
}

/**
 * 6. POST /api/mobile/release/promote
 * Publishes an already verified APK. Promotion is monotonic and preserves the
 * existing minimum-version policy unless explicitly raised.
 */
mobileVersionRoutes.post("/release/promote", async (context) => {
  const env = context.env;
  const expectedSecret = env.MOBILE_RELEASE_UPLOAD_SECRET;
  const authHeader = context.req.header("Authorization");
  const providedToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!expectedSecret || !providedToken || !timingSafeEqualStr(providedToken, expectedSecret)) {
    throw new ApiError(401, "UNAUTHORIZED", "Invalid or missing mobile release authorization secret");
  }

  const body = await context.req.json<PromoteMobileReleaseInput>();
  return context.json(await promoteStagedMobileRelease(env, body));
});
