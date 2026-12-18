import { Linking } from "react-native";
import { clearAuthSession, getAuthSession } from "../storage/secureStore";
import { acceptMobileTrackingGrant, clearNativeTrackingDiagnostics, endMobileTracking, getTrackingDiagnosticsReport, reportTrackingAuthorizationUnavailable } from "../tracking/trackingTask";
import type { TrackingDiagnosticsReport } from "../tracking/trackingDiagnostics";
import { handleDataUrlDownload } from "./downloadService";

export interface BridgeMessage {
  type: string;
  origin: string;
  payload?: any;
}

const ALLOWED_MESSAGE_TYPES = new Set([
  "AUTH_LOGOUT",
  "TRACKING_SESSION_SYNC",
  "TRACKING_SESSION_END",
  "TRACKING_AUTH_UNAVAILABLE",
  "TRACKING_DIAGNOSTICS_REQUEST",
  "TRACKING_DIAGNOSTICS_CLEAR",
  "OPEN_LOCATION_SETTINGS",
  "FILE_DOWNLOAD_DATA",
]);
const TRUSTED_WEB_ORIGINS = new Set([
  "https://g2c-demo-construction-dev.go2clients.workers.dev",
  "https://demo.go2clients.com",
]);

export function isTrustedBridgeOrigin(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "" &&
      parsed.pathname === "/" && parsed.search === "" && parsed.hash === "" && TRUSTED_WEB_ORIGINS.has(parsed.origin);
  } catch {
    return false;
  }
}

async function hasAuthorizedEmployeeSession() {
  const session = await getAuthSession();
  return Boolean(session.cookie && session.user?.employeeId && session.user.role !== "CLIENT");
}

/**
 * Builds the JavaScript string to inject into the WebView before content loads.
 * Runs in page context with strict origin isolation.
 *
 * Security Guarantees:
 * 1. Strictly guards the approved origin; disables entirely on non-matching origins.
 * 2. NEVER intercepts, stores, or logs website passwords.
 * 3. Only observes high-level session status changes and active tracking sessions.
 */
export function getInjectedBridgeScript(approvedOrigin: string, apiOrigin = approvedOrigin, platform = "android", appVersion = "1.0.0", appVersionCode = 1): string {
  const trustedOrigins = [...TRUSTED_WEB_ORIGINS];
  return `
(function() {
  var approvedOrigin = ${JSON.stringify(approvedOrigin)};
  var apiOrigin = ${JSON.stringify(apiOrigin)};
  var trustedOrigins = ${JSON.stringify(trustedOrigins)};

  // Guard: Only run bridge on the approved origin
  // if (window.location.origin !== approvedOrigin) return;
  if (window.location.origin !== approvedOrigin || trustedOrigins.indexOf(approvedOrigin) === -1) {
    return;
  }

  // Prevent multiple injections
  if (window.__TAVATTAM_BRIDGE_INITIALIZED__) {
    return;
  }
  window.__TAVATTAM_BRIDGE_INITIALIZED__ = true;

    // Signal to the webpage that it is running inside the official G2C Demo Construction Android application
  window.__TAVATTAM_NATIVE_APP__ = {
    platform: ${JSON.stringify(platform)},
    isNativeApp: true,
    version: ${JSON.stringify(appVersion)},
    versionCode: ${JSON.stringify(appVersionCode)}
  };

  function sendToNative(type, payload) {
    try {
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(JSON.stringify({
          type: type,
          origin: window.location.origin,
          payload: payload || {}
        }));
      }
    } catch (e) {
      console.warn('[Bridge] Message dispatch failed:', e);
    }
  }

  // Exchange the HttpOnly web session for a tracking-only permit.
  var originalFetch = window.fetch;
  var csrfToken = null;
  var authGeneration = 0;
  var pendingAttendanceId = null;
  var authorization = null;

  function refreshTracking(origin, attendanceId) {
    if (!csrfToken) return;
    var current = authGeneration;
    if (authorization && authorization.generation === current &&
        (!attendanceId || authorization.attendanceId === attendanceId)) return;
    var attempt = { generation: current, attendanceId: attendanceId };
    authorization = attempt;
    function isCurrent() { return current === authGeneration && authorization === attempt; }
    originalFetch(origin + '/api/employee-tracking/mobile/authorize', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(attendanceId ? { adaptive: true, attendanceId: attendanceId } : { adaptive: true, resume: true })
    }).then(function(response) {
      if (!isCurrent()) return;
      if (response.status === 401 || response.status === 403) {
        pendingAttendanceId = null;
        if (attendanceId) sendToNative('TRACKING_AUTH_UNAVAILABLE', { stop: true });
        else sendToNative('TRACKING_SESSION_END', {});
        return;
      }
      if (response.ok) return response.json().then(function(data) {
        if (!isCurrent()) return;
        if (!Object.prototype.hasOwnProperty.call(data, 'grant')) throw new Error('Missing tracking authorization');
        pendingAttendanceId = null;
        if (attendanceId && !data.grant) sendToNative('TRACKING_AUTH_UNAVAILABLE', {});
        else sendToNative('TRACKING_SESSION_SYNC', { grant: data.grant });
      });
      if (attendanceId) sendToNative('TRACKING_AUTH_UNAVAILABLE', {});
    }).catch(function() {
      if (attendanceId && isCurrent()) sendToNative('TRACKING_AUTH_UNAVAILABLE', {});
    }).finally(function() {
      if (authorization === attempt) authorization = null;
    });
  }

  window.fetch = function(input, init) {
    var request = typeof input === 'string' ? input : (input && input.url ? input.url : '');
    var url;
    try {
      url = new URL(request, window.location.href);
    } catch (_) {
      return originalFetch.apply(this, arguments);
    }
    if (url.origin !== approvedOrigin && url.origin !== apiOrigin) return originalFetch.apply(this, arguments);
    var path = url.pathname;
    if (path.charAt(path.length - 1) === '/') path = path.slice(0, -1);
    var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var login = method === 'POST' && path === '/api/auth/login';
    if (login) {
      csrfToken = null;
      pendingAttendanceId = null;
      authGeneration++;
    }
    if (path === '/api/auth/logout') {
      csrfToken = null;
      pendingAttendanceId = null;
      authGeneration++;
      sendToNative('AUTH_LOGOUT', {});
    }
    var requestGeneration = authGeneration;
    return originalFetch.apply(this, arguments).then(function(response) {
      if (requestGeneration !== authGeneration) return response;
      if (login || path === '/api/auth/me') {
        if (response.ok) {
          return response.clone().json().then(function(data) {
            if (requestGeneration !== authGeneration || typeof data.csrfToken !== 'string' || !data.csrfToken) return;
            csrfToken = data.csrfToken;
            if (!login || pendingAttendanceId) refreshTracking(url.origin, pendingAttendanceId);
          }).catch(function() {}).then(function() { return response; });
        } else if (!login && response.status === 401) {
          csrfToken = null;
          pendingAttendanceId = null;
          authGeneration++;
          sendToNative('AUTH_LOGOUT', {});
        }
      } else if (method === 'POST' && response.ok && (path === '/api/employee-attendance/check-in' || path === '/api/employee-attendance/self' || path === '/api/employee-attendance/overtime-sessions/start')) {
        return response.clone().json().then(function(data) {
          if (requestGeneration !== authGeneration || !data.success || data.alreadyActive || data.trackingEligible !== true) return;
          var id = data.activeOvertimeId || (data.attendance && data.attendance.id);
          if (typeof id !== 'string' || !id) return;
          pendingAttendanceId = id;
          if (csrfToken) refreshTracking(url.origin, id);
          else sendToNative('TRACKING_AUTH_UNAVAILABLE', {});
        }).catch(function() {}).then(function() { return response; });
      } else if (method === 'POST' && response.ok && (path === '/api/employee-attendance/check-out' || path === '/api/employee-attendance/overtime-sessions/stop')) {
        pendingAttendanceId = null;
        authGeneration++;
        sendToNative('TRACKING_SESSION_END', {});
      }
      return response;
    });
  };

  // 2. Intercept download clicks for PDF and Excel client-generated blobs/data URLs
  document.addEventListener('click', function(e) {
    var target = e.target;
    while (target && target.tagName !== 'A') {
      target = target.parentElement;
    }
    if (!target) return;

    var href = target.getAttribute('href');
    var download = target.getAttribute('download');

    if (download && href) {
      if (href.indexOf('data:') === 0) {
        e.preventDefault();
        e.stopPropagation();
        sendToNative('FILE_DOWNLOAD_DATA', {
          filename: download,
          dataUrl: href
        });
      } else if (href.indexOf('blob:') === 0) {
        e.preventDefault();
        e.stopPropagation();
        originalFetch(href)
          .then(function(r) { return r.blob(); })
          .then(function(blob) {
            var reader = new FileReader();
            reader.onloadend = function() {
              sendToNative('FILE_DOWNLOAD_DATA', {
                filename: download,
                dataUrl: reader.result
              });
            };
            reader.readAsDataURL(blob);
          })
          .catch(function(err) {
            console.warn('[Bridge] Blob conversion error:', err);
          });
      }
    }
  }, true);

  true;
})();
`;
}

/**
 * Handles incoming messages from the WebView inside React Native.
 * Strictly validates origins, message types, and payloads.
 */
export async function handleNativeBridgeMessage(
  rawEventData: string,
  approvedOrigin: string
): Promise<TrackingDiagnosticsReport | { cleared: true } | null> {
  if (typeof rawEventData !== "string" || !rawEventData.trim()) {
    return null;
  }

  let message: BridgeMessage;
  try {
    message = JSON.parse(rawEventData);
  } catch {
    console.warn("[Bridge] Discarded malformed non-JSON bridge message");
    return null;
  }

  // 1. Strict Origin Validation
  if (!message || typeof message !== "object" || typeof message.type !== "string" ||
      !isTrustedBridgeOrigin(approvedOrigin) || typeof message.origin !== "string" || message.origin !== approvedOrigin) {
    console.warn("[Bridge] Rejected a message from an untrusted or missing origin.");
    return null;
  }

  // 2. Strict Whitelist Type Validation
  if (!ALLOWED_MESSAGE_TYPES.has(message.type)) {
    console.warn("[Bridge] Discarded an unknown message type.");
    return null;
  }

  if (message.payload !== undefined && (!message.payload || typeof message.payload !== "object" || Array.isArray(message.payload))) {
    console.warn("[Bridge] Rejected a message with an invalid payload.");
    return null;
  }
  const payload = message.payload && typeof message.payload === "object" ? message.payload : {};

  if (["TRACKING_DIAGNOSTICS_REQUEST", "TRACKING_DIAGNOSTICS_CLEAR", "OPEN_LOCATION_SETTINGS"].includes(message.type) &&
      !(await hasAuthorizedEmployeeSession())) {
    console.warn("[Bridge] Rejected a native action without an authenticated employee session.");
    return null;
  }

  try {
    switch (message.type) {
      case "AUTH_LOGOUT":
        await endMobileTracking(true);
        await clearAuthSession();
        break;

      case "TRACKING_SESSION_END":
        await endMobileTracking();
        break;

      case "TRACKING_SESSION_SYNC":
        if (payload.grant === null) await endMobileTracking();
        else await acceptMobileTrackingGrant(payload.grant);
        break;

      case "TRACKING_AUTH_UNAVAILABLE":
        if (payload.stop === true) await endMobileTracking();
        reportTrackingAuthorizationUnavailable();
        break;

      case "TRACKING_DIAGNOSTICS_REQUEST":
        return await getTrackingDiagnosticsReport();

      case "TRACKING_DIAGNOSTICS_CLEAR":
        await clearNativeTrackingDiagnostics();
        return { cleared: true };

      case "OPEN_LOCATION_SETTINGS":
        await Linking.openSettings();
        break;

      case "FILE_DOWNLOAD_DATA": {
        const { filename, dataUrl } = payload;
        if (typeof filename === "string" && typeof dataUrl === "string") {
          await handleDataUrlDownload(filename, dataUrl);
        }
        break;
      }

      default:
        break;
    }
  } catch {
    console.warn("[Bridge] Could not execute bridge command.");
  }
  return null;
}
