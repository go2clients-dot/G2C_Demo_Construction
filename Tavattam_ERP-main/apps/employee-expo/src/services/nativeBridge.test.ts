import { describe, it, expect, vi, beforeEach } from "vitest";
import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: "android" },
  AppState: {
    currentState: "active",
    addEventListener: vi.fn(),
  },
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      android: { versionCode: 1 },
      version: "1.0.0",
      extra: {
        apiUrl: "https://g2c-demo-construction-api-dev.go2clients.workers.dev/api",
        webUrl: "https://g2c-demo-construction-dev.go2clients.workers.dev",
      },
    },
  },
}));

vi.mock("expo-updates", () => ({
  channel: "preview",
}));

vi.mock("expo-file-system", () => ({
  cacheDirectory: "file:///mock-cache/",
  writeAsStringAsync: vi.fn(),
  downloadAsync: vi.fn(),
  EncodingType: { Base64: "base64" },
}));

vi.mock("expo-sharing", () => ({
  isAvailableAsync: vi.fn().mockResolvedValue(true),
  shareAsync: vi.fn().mockResolvedValue(undefined),
}));

import { handleDataUrlDownload } from "./downloadService";

import {
  getInjectedBridgeScript,
  handleNativeBridgeMessage,
} from "./nativeBridge";
import { getBaseWebUrl, DEV_WEB_URL, PROD_WEB_URL } from "../api/client";
import { authorizeAttendanceTrackingApi, loginApi } from "../api/endpoints";
import * as secureStore from "../storage/secureStore";
import * as trackingTask from "../tracking/trackingTask";
import * as downloadService from "./downloadService";

vi.mock("../storage/secureStore", () => ({
  clearAuthSession: vi.fn(),
  getAuthSession: vi.fn().mockResolvedValue({ cookie: null, csrfToken: null }),
  saveAuthSession: vi.fn(),
}));

vi.mock("../tracking/trackingTask", () => ({
  acceptMobileTrackingGrant: vi.fn(),
  endMobileTracking: vi.fn(),
  reportTrackingAuthorizationUnavailable: vi.fn(),
}));

describe("Native Bridge Security & Origin Validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("getInjectedBridgeScript", () => {
    it("generates script strictly guarding the approved origin", () => {
      const script = getInjectedBridgeScript(PROD_WEB_URL);
      expect(script).toContain(PROD_WEB_URL);
      expect(script).toContain("if (window.location.origin !== approvedOrigin)");
      expect(script).toContain("window.__TAVATTAM_NATIVE_APP__");
    });

    it("reports the authoritative installed app version to the web bridge", () => {
      const script = getInjectedBridgeScript(PROD_WEB_URL, PROD_WEB_URL, "android", "1.2.1", 4);
      expect(script).toContain('version: "1.2.1"');
      expect(script).toContain('versionCode: 4');
      expect(script).not.toContain("1.1.0");
    });

    it("ensures no website passwords are ever intercepted, parsed, or stored", () => {
      const script = getInjectedBridgeScript(PROD_WEB_URL);
      // Strict security verification: Script must never reference password fields
      expect(script).not.toContain("password");
      expect(script).not.toContain("AUTH_LOGIN_CREDENTIALS");
    });

    it("observes high-level session status changes and active tracking sessions", () => {
      const script = getInjectedBridgeScript(DEV_WEB_URL);
      expect(script).toContain("/api/auth/me");
      expect(script).toContain("/api/auth/logout");
      expect(script).toContain("/api/employee-tracking/mobile/authorize");
      expect(script).toContain("/api/employee-attendance/check-in");
      expect(script).toContain("/api/employee-attendance/check-out");
      expect(script).toContain("credentials: 'include'");
    });

    it("uses the login response to authorize an eligible check-in and overtime without polling", async () => {
      const postMessage = vi.fn();
      const webpage = {
        location: { href: `${DEV_WEB_URL}/attendance`, origin: DEV_WEB_URL },
        ReactNativeWebView: { postMessage },
        fetch: vi.fn(async (url: string) => {
          if (url.endsWith("/auth/login")) return Response.json({ csrfToken: "csrf-only" });
          if (url.endsWith("/mobile/authorize")) return Response.json({ grant: { permit: "scoped" } });
          if (url.endsWith("/check-in")) return Response.json({ success: true, trackingEligible: true, attendance: { id: "regular" } });
          if (url.endsWith("/overtime-sessions/start")) return Response.json({ success: true, trackingEligible: true, activeOvertimeId: "overtime" });
          return Response.json({ success: true });
        }),
      };
      const originalFetch = webpage.fetch;
      new Function("window", "document", "URL", getInjectedBridgeScript(DEV_WEB_URL))(
        webpage, { addEventListener: vi.fn() }, URL,
      );
      const post = webpage.fetch as unknown as typeof fetch;
      const login = await post("/api/auth/login", { method: "POST" });
      expect(await login.json()).toEqual({ csrfToken: "csrf-only" });
      expect(originalFetch).toHaveBeenCalledTimes(1);
      const punch = await post("/api/employee-attendance/check-in", { method: "POST" });
      expect(await punch.json()).toMatchObject({ attendance: { id: "regular" } });
      await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith(JSON.stringify({
        type: "TRACKING_SESSION_SYNC", origin: DEV_WEB_URL, payload: { grant: { permit: "scoped" } },
      })));
      expect(originalFetch).toHaveBeenCalledWith(
        `${DEV_WEB_URL}/api/employee-tracking/mobile/authorize`,
        {
          method: "POST", credentials: "include",
          headers: { "X-CSRF-Token": "csrf-only", "Content-Type": "application/json" },
          body: JSON.stringify({ adaptive: true, attendanceId: "regular" }),
        },
      );
      await post("/api/employee-attendance/check-out", { method: "POST" });
      expect(postMessage).toHaveBeenLastCalledWith(JSON.stringify({
        type: "TRACKING_SESSION_END", origin: DEV_WEB_URL, payload: {},
      }));
      await post("/api/employee-attendance/overtime-sessions/start", { method: "POST" });
      expect(originalFetch).toHaveBeenCalledWith(`${DEV_WEB_URL}/api/employee-tracking/mobile/authorize`,
        expect.objectContaining({ body: JSON.stringify({ adaptive: true, attendanceId: "overtime" }) }));
      await vi.waitFor(() => expect(postMessage).toHaveBeenLastCalledWith(JSON.stringify({
        type: "TRACKING_SESSION_SYNC", origin: DEV_WEB_URL, payload: { grant: { permit: "scoped" } },
      })));
      await post("/api/employee-attendance/overtime-sessions/stop", { method: "POST" });
      expect(postMessage).toHaveBeenLastCalledWith(JSON.stringify({
        type: "TRACKING_SESSION_END", origin: DEV_WEB_URL, payload: {},
      }));
    });

    it("deduplicates an in-flight punch authorization and discards its result after checkout", async () => {
      let completeAuthorization!: (response: Response) => void;
      const response = new Promise<Response>((resolve) => { completeAuthorization = resolve; });
      const postMessage = vi.fn();
      const originalFetch = vi.fn(async (url: string) => {
        if (url.endsWith("/auth/login") || url.endsWith("/auth/me")) return Response.json({ csrfToken: "fixture" });
        if (url.endsWith("/mobile/authorize")) return response;
        if (url.endsWith("/check-in")) return Response.json({ success: true, trackingEligible: true, attendance: { id: "regular" } });
        return Response.json({ success: true });
      });
      const webpage = { location: { origin: DEV_WEB_URL, href: DEV_WEB_URL }, ReactNativeWebView: { postMessage }, fetch: originalFetch };
      new Function("window", "document", "URL", getInjectedBridgeScript(DEV_WEB_URL))(
        webpage, { addEventListener: vi.fn() }, URL,
      );
      const post = webpage.fetch as unknown as typeof fetch;
      await post("/api/auth/login", { method: "POST" });
      await Promise.all([post("/api/employee-attendance/check-in", { method: "POST" }), post("/api/auth/me")]);
      expect(originalFetch.mock.calls.filter(([url]) => url.endsWith("/mobile/authorize"))).toHaveLength(1);
      await post("/api/employee-attendance/check-out", { method: "POST" });
      completeAuthorization(Response.json({ grant: { permit: "expired-punch" } }));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(postMessage.mock.calls.map(([message]) => JSON.parse(message).type)).toEqual(["TRACKING_SESSION_END"]);
    });

    it("ignores failed sign-ins, ineligible punches and duplicates, and resumes only existing tracking on session refresh", async () => {
      const postMessage = vi.fn();
      const originalFetch = vi.fn(async (url: string) => {
        if (url.endsWith("/auth/login")) return Response.json({ csrfToken: "rejected-token" }, { status: 401 });
        if (url.endsWith("/auth/me")) return Response.json({ csrfToken: "fixture" });
        if (url.endsWith("/mobile/authorize")) return Response.json({ grant: null });
        if (url.endsWith("/self")) return Response.json({ success: true, alreadyActive: true, trackingEligible: true, attendance: { id: "regular" } });
        return Response.json({ success: true, trackingEligible: false, attendance: { id: "regular" } });
      });
      const webpage = { location: { origin: DEV_WEB_URL, href: DEV_WEB_URL }, ReactNativeWebView: { postMessage }, fetch: originalFetch };
      new Function("window", "document", "URL", getInjectedBridgeScript(DEV_WEB_URL))(
        webpage, { addEventListener: vi.fn() }, URL,
      );
      const post = webpage.fetch as unknown as typeof fetch;
      await post("/api/auth/login", { method: "POST" });
      await post("/api/employee-attendance/check-in", { method: "POST" });
      await post("/api/employee-attendance/self", { method: "POST" });
      expect(originalFetch.mock.calls.filter(([url]) => url.endsWith("/mobile/authorize"))).toHaveLength(0);
      await post("/api/auth/me");
      expect(originalFetch).toHaveBeenLastCalledWith(`${DEV_WEB_URL}/api/employee-tracking/mobile/authorize`,
        expect.objectContaining({ body: JSON.stringify({ adaptive: true, resume: true }) }));
    });

    it("intercepts client-generated PDF and Excel download anchor clicks", () => {
      const script = getInjectedBridgeScript(DEV_WEB_URL);
      expect(script).toContain("FILE_DOWNLOAD_DATA");
      expect(script).toContain("data:");
      expect(script).toContain("blob:");
    });

    it("passes a My Salary payslip blob through the WebView to native PDF sharing", async () => {
      const filename = "Tavattam-Payslip-EMP001-2026-11.pdf";
      const blobUrl = `blob:${DEV_WEB_URL}/payslip`;
      const pdfBytes = "%PDF-1.7";
      const base64 = btoa(pdfBytes);
      const postMessage = vi.fn((message: string) => handleNativeBridgeMessage(message, DEV_WEB_URL));
      const webpage = {
        location: { href: `${DEV_WEB_URL}/my-salary`, origin: DEV_WEB_URL },
        ReactNativeWebView: { postMessage },
        fetch: vi.fn(async () => new Response(pdfBytes, { headers: { "Content-Type": "application/pdf" } })),
      };
      const addEventListener = vi.fn();
      class MockFileReader {
        result = "";
        onloadend?: () => void;

        async readAsDataURL(blob: Blob) {
          this.result = `data:${blob.type};base64,${btoa(await blob.text())}`;
          this.onloadend?.();
        }
      }
      new Function("window", "document", "URL", "FileReader", getInjectedBridgeScript(DEV_WEB_URL))(
        webpage, { addEventListener }, URL, MockFileReader,
      );
      const click = addEventListener.mock.calls.find(([event]) => event === "click")?.[1];
      const preventDefault = vi.fn();
      click({
        target: {
          tagName: "A",
          getAttribute: (attribute: string) => ({ download: filename, href: blobUrl })[attribute],
        },
        preventDefault,
        stopPropagation: vi.fn(),
      });

      expect(preventDefault).toHaveBeenCalled();
      const fileUri = `file:///mock-cache/${filename}`;
      await vi.waitFor(() => expect(Sharing.shareAsync).toHaveBeenCalledWith(fileUri, {
        dialogTitle: `G2C Demo Construction - ${filename}`,
        mimeType: "application/pdf",
      }));
      expect(FileSystem.writeAsStringAsync).toHaveBeenCalledWith(fileUri, base64, { encoding: "base64" });
    });
  });

  it("uses the native login cookie and CSRF token for attendance-scoped tracking authorization", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ csrfToken: "native-csrf", user: { role: "EMPLOYEE" } },
      { headers: { "Set-Cookie": "tavattam_session=native-session; HttpOnly; Path=/" } }))
      .mockResolvedValueOnce(Response.json({ grant: null }));
    vi.stubGlobal("fetch", fetch);
    try {
      vi.mocked(secureStore.getAuthSession).mockResolvedValueOnce({ cookie: null, csrfToken: null, user: null })
        .mockResolvedValueOnce({ cookie: "native-session", csrfToken: "native-csrf", user: null });
      expect(await loginApi("fixture@example.test", "fixture-only")).toMatchObject({ ok: true });
      expect(secureStore.saveAuthSession).toHaveBeenCalledWith("native-session", "native-csrf", { role: "EMPLOYEE" });
      expect(await authorizeAttendanceTrackingApi("regular", false)).toMatchObject({ ok: true });
      expect(fetch).toHaveBeenLastCalledWith(expect.stringMatching(/\/employee-tracking\/mobile\/authorize$/), expect.objectContaining({
        headers: expect.objectContaining({ Cookie: "tavattam_session=native-session", "X-CSRF-Token": "native-csrf" }),
        body: JSON.stringify({ attendanceId: "regular", resume: false, adaptive: true }),
      }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe("handleNativeBridgeMessage", () => {
    it("strictly rejects messages from unapproved origins", async () => {
      const rawMessage = JSON.stringify({
        type: "TRACKING_SESSION_SYNC",
        origin: "https://malicious-site.com",
        payload: { hasActiveSession: true },
      });

      await handleNativeBridgeMessage(rawMessage, PROD_WEB_URL);

      expect(trackingTask.acceptMobileTrackingGrant).not.toHaveBeenCalled();
    });

    it("strictly rejects unwhitelisted message types", async () => {
      const rawMessage = JSON.stringify({
        type: "PRIVILEGED_EXECUTE_COMMAND",
        origin: PROD_WEB_URL,
        payload: { cmd: "malicious" },
      });

      await handleNativeBridgeMessage(rawMessage, PROD_WEB_URL);

      expect(trackingTask.acceptMobileTrackingGrant).not.toHaveBeenCalled();
    });

    it("passes only dedicated tracking grants through the trusted bridge", async () => {
      const grant = { sessionId: "session", attendanceId: "attendance", permit: "signed-tracking-permit" };
      await handleNativeBridgeMessage(JSON.stringify({
        type: "TRACKING_SESSION_SYNC", origin: PROD_WEB_URL, payload: { grant },
      }), PROD_WEB_URL);
      expect(trackingTask.acceptMobileTrackingGrant).toHaveBeenCalledWith(grant);
    });

    it("ends the location provider immediately after check-out or authorization loss", async () => {
      await handleNativeBridgeMessage(JSON.stringify({
        type: "TRACKING_SESSION_END", origin: PROD_WEB_URL,
      }), PROD_WEB_URL);
      await handleNativeBridgeMessage(JSON.stringify({
        type: "TRACKING_SESSION_SYNC", origin: PROD_WEB_URL, payload: { grant: null },
      }), PROD_WEB_URL);
      expect(trackingTask.endMobileTracking).toHaveBeenCalledTimes(2);
    });

    it("stops tracking and clears local credentials at logout", async () => {
      await handleNativeBridgeMessage(JSON.stringify({
        type: "AUTH_LOGOUT", origin: PROD_WEB_URL,
      }), PROD_WEB_URL);
      expect(trackingTask.endMobileTracking).toHaveBeenCalledWith(true);
      expect(secureStore.clearAuthSession).toHaveBeenCalled();
    });

    it("handles FILE_DOWNLOAD_DATA for PDF/Excel reports", async () => {
      const spy = vi.spyOn(downloadService, "handleDataUrlDownload").mockResolvedValueOnce(true);

      const rawMessage = JSON.stringify({
        type: "FILE_DOWNLOAD_DATA",
        origin: PROD_WEB_URL,
        payload: {
          filename: "Financial_Report_2026.pdf",
          dataUrl: "data:application/pdf;base64,JVBERi0xLjQK...",
        },
      });

      await handleNativeBridgeMessage(rawMessage, PROD_WEB_URL);

      expect(spy).toHaveBeenCalledWith(
        "Financial_Report_2026.pdf",
        "data:application/pdf;base64,JVBERi0xLjQK..."
      );
    });
  });

  describe("getBaseWebUrl", () => {
    it("returns PROD_WEB_URL for production and DEV_WEB_URL for preview", () => {
      expect(getBaseWebUrl()).toBe(DEV_WEB_URL);
      expect(DEV_WEB_URL).toBe(
        "https://g2c-demo-construction-dev.go2clients.workers.dev"
      );
      expect(PROD_WEB_URL).toBe("https://demo.go2clients.com");
    });
  });
});
