import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "1.2.1", android: { versionCode: 4 } } } }));
vi.mock("../api/client", () => ({ getBaseApiUrl: () => "https://dev.example.test/api" }));

import { checkAppVersionRequirements, getInstalledVersionInfo } from "./versionService";

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));

describe("native version policy", () => {
  it("uses the authoritative installed native version and reports optional updates", async () => {
    expect(getInstalledVersionInfo()).toEqual({ versionCode: 4, versionName: "1.2.1" });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ minVersionCode: 3, latestVersionCode: 5, latestVersionName: "1.3.0", apkUrl: "https://downloads.example.test/tavattam.apk" }), { status: 200 }));
    await expect(checkAppVersionRequirements()).resolves.toMatchObject({ isMandatoryUpdate: false, isOptionalUpdate: true, latestVersionCode: 5 });
  });

  it("requires a deliberate minimum-version decision and rejects insecure APK links", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ minVersionCode: 5, latestVersionCode: 5, latestVersionName: "1.3.0", apkUrl: "http://downloads.example.test/tavattam.apk" }), { status: 200 }));
    await expect(checkAppVersionRequirements()).resolves.toMatchObject({ isMandatoryUpdate: true, isOptionalUpdate: false, apkUrl: "" });
  });
});
