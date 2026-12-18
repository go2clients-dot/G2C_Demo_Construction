import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import app from "../index";
import { sha256 } from "../lib/crypto";

describe("Mobile Version System & Distribution Security", () => {
  const mockR2Store = new Map<string, ArrayBuffer | string>();

  const mockDocumentsBucket = {
    async get(key: string) {
      const data = mockR2Store.get(key);
      if (!data) return null;
      const size = typeof data === "string" ? Buffer.byteLength(data) : data.byteLength;
      return {
        body: data,
        size,
        httpEtag: '"mock-etag"',
        arrayBuffer: async () => typeof data === "string" ? new TextEncoder().encode(data).buffer : data,
        text: async () => (typeof data === "string" ? data : new TextDecoder().decode(data)),
      };
    },
    async put(key: string, value: any) {
      mockR2Store.set(key, value);
      return { key };
    },
    async list(options?: { prefix?: string }) {
      const prefix = options?.prefix ?? "";
      const objects = Array.from(mockR2Store.keys())
        .filter((key) => key.startsWith(prefix))
        .map((key) => ({ key }));
      return { objects, truncated: false };
    },
  };

  const validSecret = "secure-mobile-release-secret-key-123456789";
  const approvalStore = new Map<string, any>();
  const approvalStub = {
    async fetch(input: Request | string, init?: RequestInit) {
      const path = new URL(typeof input === "string" ? input : input.url).pathname;
      if (["/enter", "/leave", "/begin", "/activate", "/open"].includes(path)) return Response.json({ ok: true, mode: "OPEN", activeRequests: 0 });
      if (path === "/status") return Response.json({ mode: "OPEN", activeRequests: 0, generation: 0 });
      const body = JSON.parse(typeof input === "string" ? String(init?.body || "{}") : await input.text());
      if (path.endsWith("/create")) { approvalStore.set(body.id, body); return Response.json({ ok: true }); }
      const approval = approvalStore.get(body.id);
      if (path.endsWith("/reserve")) {
        if (!approval || approval.tokenHash !== body.tokenHash || approval.status !== "active" ||
            (approval.expiresAt && Date.parse(approval.expiresAt) <= Date.now())) {
          return Response.json({ error: "INVALID_RELEASE_APPROVAL" }, { status: 403 });
        }
        approval.status = "reserved"; approval.reservationId = body.reservationId; return Response.json({ ok: true });
      }
      if (path.endsWith("/complete")) { if (!approval || approval.reservationId !== body.reservationId) return Response.json({ error: "INVALID_RELEASE_RESERVATION" }, { status: 409 }); approval.status = "consumed"; return Response.json({ ok: true }); }
      if (path.endsWith("/release")) { if (approval?.reservationId === body.reservationId) approval.status = "active"; return Response.json({ ok: true }); }
      return new Response("Not found", { status: 404 });
    },
  };

  const db = new DatabaseSync(":memory:");
  const baseEnv = {
    DB: {
      raw: db,
      prepare(query: string) {
        return {
          async first() { return db.prepare(query).get() ?? null; },
          async all() { return { results: db.prepare(query).all() }; },
        };
      },
    },
    ENVIRONMENT: "development",
    WEB_ORIGIN: "https://g2c-demo-construction-dev.go2clients.workers.dev",
    SESSION_TTL_HOURS: "12",
    SESSION_PEPPER: "test-pepper-token",
    MOBILE_RELEASE_UPLOAD_SECRET: validSecret,
    MIN_ANDROID_VERSION_CODE: "2",
    LATEST_ANDROID_VERSION_CODE: "3",
    LATEST_ANDROID_VERSION_NAME: "1.1.0",
    ANDROID_APK_DOWNLOAD_URL: "https://g2c-demo-construction.go2clients.workers.dev/api/mobile/download",
    DOCUMENTS: mockDocumentsBucket,
  } as any;
  const approvalEnv = baseEnv;

  async function seedApproval(
    versionCode: number,
    versionName: string,
    sourceCommit: string,
    checksum: string,
    overrides: { environment?: string; expiresAt?: string } = {},
  ) {
    const approvalId = `approval-${versionCode}-${Math.random().toString(36).slice(2, 8)}`;
    const approvalToken = `approval-token-${versionCode}-${Math.random().toString(36).slice(2, 8)}`;
    await approvalStub.fetch(new Request("https://maintenance-gate/mobile-release-approval/create", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: approvalId,
        tokenHash: await sha256(approvalToken),
        status: "active",
        expiresAt: overrides.expiresAt ?? new Date(Date.now() + 10 * 60_000).toISOString(),
      }),
    }));
    return {
      approvalId,
      approvalToken,
      approvalCommit: sourceCommit,
      approvalEnvironment: overrides.environment ?? "preview",
      approvalChecksum: checksum,
    };
  }

  // Helper to create a valid fake APK (> 10 KB with zip magic bytes 0x50, 0x4B, 0x03, 0x04 and AndroidManifest.xml)
  function createFakeApkFile(
    filename = "app-release.apk",
    sizeBytes = 15 * 1024,
    includeManifest = true
  ): File {
    const buffer = new Uint8Array(sizeBytes);
    buffer[0] = 0x50; // 'P'
    buffer[1] = 0x4b; // 'K'
    buffer[2] = 0x03;
    buffer[3] = 0x04;

    if (includeManifest) {
      const manifestBytes = new TextEncoder().encode("AndroidManifest.xml");
      buffer.set(manifestBytes, 30);
    }

    return new File([buffer], filename, {
      type: "application/vnd.android.package-archive",
    });
  }

  it("1. GET /api/mobile/version returns mobile version configuration without requiring authentication", async () => {
    const res = await app.request("/api/mobile/version", {}, baseEnv);
    expect(res.status).toBe(200);

    const json = await res.json<any>();
    expect(json.platform).toBe("android");
    expect(json.minVersionCode).toBe(2);
    expect(json.latestVersionCode).toBe(3);
    expect(json.latestVersionName).toBe("1.1.0");
    expect(json.apkUrl).toBe(baseEnv.ANDROID_APK_DOWNLOAD_URL);
    expect(json.isUpdateRequired).toBe(false);
  });

  it("2. GET /api/mobile/version detects when client versionCode is outdated", async () => {
    const res = await app.request("/api/mobile/version?versionCode=1", {}, baseEnv);
    expect(res.status).toBe(200);

    const json = await res.json<any>();
    expect(json.minVersionCode).toBe(2);
    expect(json.isUpdateRequired).toBe(true);
  });

  it("3. GET /api/mobile/version detects when client versionCode is up to date", async () => {
    const res = await app.request("/api/mobile/version?versionCode=2", {}, baseEnv);
    expect(res.status).toBe(200);

    const json = await res.json<any>();
    expect(json.isUpdateRequired).toBe(false);
  });

  it("4. Web users and standard requests are not blocked by version enforcement", async () => {
    const res = await app.request("/api/health", {}, baseEnv);
    expect(res.status).toBe(200);
  });

  it("5. Client version enforcement does NOT bypass authentication for protected routes", async () => {
    const res = await app.request(
      "/api/expense-types",
      {
        headers: {
          "x-app-platform": "android",
          "x-app-version-code": "999",
        },
      },
      baseEnv
    );
    expect(res.status).toBe(401);
  });

  it("6. POST /api/mobile/release/upload rejects requests with invalid secret", async () => {
    const formData = new FormData();
    formData.append("apk", createFakeApkFile());
    formData.append("versionCode", "2");

    const res = await app.request(
      "/api/mobile/release/upload",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer invalid-wrong-secret",
        },
        body: formData,
      },
      baseEnv
    );

    expect(res.status).toBe(401);
  });

  it("7. POST /api/mobile/release/upload rejects invalid package IDs", async () => {
    const formData = new FormData();
    formData.append("apk", createFakeApkFile());
    formData.append("versionCode", "2");
    formData.append("packageId", "com.malicious.fake.app");

    const res = await app.request(
      "/api/mobile/release/upload",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${validSecret}`,
        },
        body: formData,
      },
      baseEnv
    );

    expect(res.status).toBe(422);
    const json = await res.json<any>();
    expect(json.error.code).toBe("INVALID_PACKAGE_ID");
  });

  it("8. POST /api/mobile/release/upload rejects archives without AndroidManifest.xml", async () => {
    const formData = new FormData();
    formData.append("apk", createFakeApkFile("not-real-app.apk", 15 * 1024, false));
    formData.append("versionCode", "2");

    const res = await app.request(
      "/api/mobile/release/upload",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${validSecret}`,
        },
        body: formData,
      },
      baseEnv
    );

    expect(res.status).toBe(422);
    const json = await res.json<any>();
    expect(json.error.code).toBe("INVALID_APK_STRUCTURE");
  });

  it("9. POST /api/mobile/release/upload rejects APKs below minimum size", async () => {
    const formData = new FormData();
    const tinyFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "tiny.apk");
    formData.append("apk", tinyFile);
    formData.append("versionCode", "2");

    const res = await app.request(
      "/api/mobile/release/upload",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${validSecret}`,
        },
        body: formData,
      },
      baseEnv
    );

    expect(res.status).toBe(422);
    const json = await res.json<any>();
    expect(json.error.code).toBe("INVALID_FILE_SIZE");
  });

  it("10. POST /api/mobile/release/upload accepts valid verified APK and stores metadata", async () => {
    const formData = new FormData();
    formData.append("apk", createFakeApkFile("tavattam-release.apk", 15 * 1024, true));
    formData.append("versionCode", "2");
    formData.append("versionName", "1.1.0");
    formData.append("packageId", "com.go2clients.construction.dev");
    formData.append("releaseNotes", "Added GPS accuracy improvements");
    formData.append("sourceCommit", "a".repeat(40));
    formData.append("releaseEnvironment", "preview");

    const res = await app.request(
      "/api/mobile/release/upload",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${validSecret}`,
        },
        body: formData,
      },
      baseEnv
    );

    expect(res.status).toBe(200);
    const json = await res.json<any>();
    expect(json.ok).toBe(true);
    expect(json.checksum).toBeDefined();
    expect(mockR2Store.has("releases/mobile/g2c-construction-v2.apk")).toBe(true);
    expect(mockR2Store.has("releases/mobile/g2c-construction-latest.apk")).toBe(false);
    expect(mockR2Store.has("releases/mobile/metadata.json")).toBe(true);
    expect(mockR2Store.has("releases/mobile/metadata.json")).toBe(true);
  });

  it("11. GET /api/mobile/version uses the published R2 metadata after an APK upload", async () => {
    const res = await app.request("/api/mobile/version", {}, baseEnv);
    expect(res.status).toBe(200);

    const json = await res.json<any>();
    expect(json.latestVersionCode).toBe(2);
    expect(json.latestVersionName).toBe("1.1.0");
    expect(json.releaseNotes).toBe("Added GPS accuracy improvements");
  });

  it("12. GET /api/mobile/metadata returns the stored release metadata descriptor", async () => {
    const res = await app.request("/api/mobile/metadata", {}, baseEnv);
    expect(res.status).toBe(200);
    const json = await res.json<any>();
    expect(json.latestVersionCode).toBe(2);
    expect(json.latestVersionName).toBe("1.1.0");
    expect(json.packageId).toBe("com.go2clients.construction.dev");
  });

  it("13. GET /api/mobile/download streams latest verified APK with proper archive headers", async () => {
    const res = await app.request("/api/mobile/download", {}, baseEnv);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/vnd.android.package-archive");
    expect(res.headers.get("Content-Disposition")).toContain('filename="g2c-construction.apk"');
  });

  it("14. GET /api/mobile/download/:versionCode streams version-specific APK", async () => {
    const res = await app.request("/api/mobile/download/2", {}, baseEnv);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/vnd.android.package-archive");
    expect(res.headers.get("Content-Disposition")).toContain('filename="g2c-construction-v2.apk"');
  });

  it("15. POST /api/mobile/release/upload rejects version code regressions against existing release", async () => {
    const formData = new FormData();
    formData.append("apk", createFakeApkFile("tavattam-release.apk", 15 * 1024, true));
    formData.append("versionCode", "1"); // Attempt to downgrade below existing release 2
    formData.append("versionName", "1.0.0");
    formData.append("packageId", "com.go2clients.construction.dev");

    const res = await app.request(
      "/api/mobile/release/upload",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${validSecret}`,
        },
        body: formData,
      },
      baseEnv
    );

    expect(res.status).toBe(422);
    const json = await res.json<any>();
    expect(json.error.code).toBe("REGRESSION_VERSION_CODE");
  });

  it("16. verified uploads publish directly without an ERP approval gate", async () => {
    const formData = new FormData();
    formData.append("apk", createFakeApkFile("tavattam-release-v3.apk", 15 * 1024, true));
    formData.append("versionCode", "3");
    formData.append("versionName", "1.2.0");
    formData.append("packageId", "com.go2clients.construction.dev");
    formData.append("publish", "false");
    formData.append("sourceCommit", "b".repeat(40));
    formData.append("releaseEnvironment", "preview");

    const upload = await app.request("/api/mobile/release/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}` },
      body: formData,
    }, baseEnv);
    expect(upload.status).toBe(200);
    expect((await upload.json<any>()).published).toBe(true);

    const downloaded = await app.request("/api/mobile/download", {}, baseEnv);
    expect(downloaded.status).toBe(200);

    const promoted = await (await app.request("/api/mobile/version?versionCode=2", {}, baseEnv)).json<any>();
    expect(promoted.minVersionCode).toBe(3);
    expect(promoted.latestVersionCode).toBe(3);
    expect(promoted.isUpdateRequired).toBe(true);
  });

  it("16a. the application-level release approval endpoint is removed", async () => {
    const response = await app.request("/api/admin/mobile-release/approve", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${validSecret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        versionCode: 4,
        versionName: "1.2.1",
        sourceCommit: "d".repeat(40),
        checksum: "a".repeat(64),
        environment: "preview",
        physicalTestConfirmation: true,
      }),
    }, baseEnv);
    expect(response.status).toBe(401);
  });

  it("16b. promotion still requires the mobile distribution credential", async () => {
    const response = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: {
        Authorization: "Bearer invalid-mobile-secret",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ versionCode: 99, versionName: "9.9.9" }),
    }, approvalEnv);
    expect(response.status).toBe(401);
  });

  it("17. older native builds receive the mandatory requirement while response shape remains compatible", async () => {
    const nextRelease = new FormData();
    nextRelease.append("apk", createFakeApkFile("tavattam-release-v5.apk", 15 * 1024, true));
    nextRelease.append("versionCode", "5");
    nextRelease.append("versionName", "1.2.2");
    nextRelease.append("packageId", "com.go2clients.construction.dev");
    nextRelease.append("publish", "false");
    nextRelease.append("sourceCommit", "c".repeat(40));
    nextRelease.append("releaseEnvironment", "preview");
    await app.request("/api/mobile/release/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}` },
      body: nextRelease,
    }, baseEnv);
    for (const versionCode of [3, 4]) {
      const res = await app.request(`/api/mobile/version?platform=android&versionCode=${versionCode}`, {}, baseEnv);
      const json = await res.json<any>();
      expect(res.status).toBe(200);
      expect(json).toHaveProperty("minVersionCode");
      expect(json).toHaveProperty("latestVersionCode");
      expect(json).toHaveProperty("latestVersionName");
      expect(json).toHaveProperty("apkUrl");
      expect(json.isUpdateRequired).toBe(true);
    }
  });

  it("18. an older release cannot overwrite newer mandatory-version metadata", async () => {
    const promote = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ versionCode: 2, versionName: "1.1.0", packageId: "com.go2clients.construction.dev" }),
    }, baseEnv);
    expect(promote.status).toBe(409);
    expect((await promote.json<any>()).error.code).toBe("RELEASE_VERSION_NOT_NEWER");
  });

  it.skip("19. legacy approval-bound promotion checks are removed with the application approval workflow", async () => {
    const stagedCommit = "318650f3bb47f1c0fdabb4c2078b8bfe55eb117b";
    const stage6 = new FormData();
    stage6.append("apk", createFakeApkFile("g2c-release-v6.apk", 15 * 1024, true));
    stage6.append("versionCode", "6");
    stage6.append("versionName", "1.2.3");
    stage6.append("packageId", "com.go2clients.construction.dev");
    stage6.append("sourceCommit", stagedCommit);
    stage6.append("releaseEnvironment", "preview");
    const uploadRes = await app.request("/api/mobile/release/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}` },
      body: stage6,
    }, baseEnv);
    expect(uploadRes.status).toBe(200);
    const checksum = JSON.parse(await (await mockDocumentsBucket.get("releases/mobile/staging-v6.json"))!.text()).checksum;

    // Wrong package identifier
    const validApproval = await seedApproval(6, "1.2.3", stagedCommit, checksum);
    const wrongPkg = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ versionCode: 6, versionName: "1.2.3", packageId: "com.go2clients.construction", ...validApproval }),
    }, approvalEnv);
    expect(wrongPkg.status).toBe(422);

    // Wrong environment
    const wrongEnv = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        versionCode: 6, versionName: "1.2.3", packageId: "com.go2clients.construction.dev",
        ...validApproval, approvalEnvironment: "production",
      }),
    }, approvalEnv);
    expect(wrongEnv.status).toBe(403);

    // Wrong checksum
    const wrongChecksum = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        versionCode: 6, versionName: "1.2.3", packageId: "com.go2clients.construction.dev",
        ...validApproval, approvalChecksum: "0".repeat(64),
      }),
    }, approvalEnv);
    expect(wrongChecksum.status).toBe(403);

    // Wrong original source commit
    const wrongCommit = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        versionCode: 6, versionName: "1.2.3", packageId: "com.go2clients.construction.dev",
        ...validApproval, approvalCommit: "f".repeat(40),
      }),
    }, approvalEnv);
    expect(wrongCommit.status).toBe(403);

    // Wrong version code
    const wrongVersion = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        versionCode: 99, versionName: "1.2.3", packageId: "com.go2clients.construction.dev",
        ...validApproval,
      }),
    }, approvalEnv);
    expect(wrongVersion.status).toBe(409);

    // Expired approval token
    const expiredApproval = await seedApproval(6, "1.2.3", stagedCommit, checksum, {
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const expiredRes = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        versionCode: 6, versionName: "1.2.3", packageId: "com.go2clients.construction.dev",
        ...expiredApproval,
      }),
    }, approvalEnv);
    expect(expiredRes.status).toBe(403);

    // Valid promotion (preserves minVersionCode = 5 from previous metadata, does not raise to 6)
    const promoted = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        versionCode: 6, versionName: "1.2.3", packageId: "com.go2clients.construction.dev",
        ...validApproval,
      }),
    }, approvalEnv);
    expect(promoted.status).toBe(200);
    const promotedJson = await promoted.json<any>();
    expect(promotedJson.latestVersionCode).toBe(6);
    expect(promotedJson.minVersionCode).toBe(5);

    // Reused approval token must be rejected even if another version is staged
    const stage7 = new FormData();
    stage7.append("apk", createFakeApkFile("g2c-release-v7.apk", 15 * 1024, true));
    stage7.append("versionCode", "7");
    stage7.append("versionName", "1.2.4");
    stage7.append("packageId", "com.go2clients.construction.dev");
    stage7.append("sourceCommit", stagedCommit);
    stage7.append("releaseEnvironment", "preview");
    await app.request("/api/mobile/release/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}` },
      body: stage7,
    }, baseEnv);
    const checksum7 = JSON.parse(await (await mockDocumentsBucket.get("releases/mobile/staging-v7.json"))!.text()).checksum;
    const reused = await app.request("/api/mobile/release/promote", {
      method: "POST",
      headers: { Authorization: `Bearer ${validSecret}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        versionCode: 7, versionName: "1.2.4", packageId: "com.go2clients.construction.dev",
        ...validApproval, approvalChecksum: checksum7,
      }),
    }, approvalEnv);
    expect(reused.status).toBe(403);
  });

  it("20. production staging accepts the authoritative Tavattam Android package and rejects the obsolete package", async () => {
    const productionEnv = { ...baseEnv, ENVIRONMENT: "production" };
    const wrongPackage = new FormData();
    wrongPackage.append("apk", createFakeApkFile("wrong-package.apk", 15 * 1024, true));
    wrongPackage.append("versionCode", "101");
    wrongPackage.append("versionName", "2.0.0");
    wrongPackage.append("packageId", "com.go2clients.construction");
    wrongPackage.append("sourceCommit", "b".repeat(40));
    wrongPackage.append("releaseEnvironment", "production");
    const rejected = await app.request("/api/mobile/release/upload", {
      method: "POST", headers: { Authorization: `Bearer ${validSecret}` }, body: wrongPackage,
    }, productionEnv);
    expect(rejected.status).toBe(422);
    expect((await rejected.json<any>()).error.code).toBe("INVALID_PACKAGE_ID");

    const validPackage = new FormData();
    validPackage.append("apk", createFakeApkFile("tavattam-production.apk", 15 * 1024, true));
    validPackage.append("versionCode", "101");
    validPackage.append("versionName", "2.0.0");
    validPackage.append("packageId", "com.tavattam.erp.tracking");
    validPackage.append("sourceCommit", "b".repeat(40));
    validPackage.append("releaseEnvironment", "production");
    const accepted = await app.request("/api/mobile/release/upload", {
      method: "POST", headers: { Authorization: `Bearer ${validSecret}` }, body: validPackage,
    }, productionEnv);
    expect(accepted.status).toBe(200);
    expect((await accepted.json<any>()).packageId).toBe("com.tavattam.erp.tracking");
  });
});
