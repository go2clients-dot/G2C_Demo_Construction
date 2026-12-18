import { ApiClientError } from "./api";

export const attendanceActionLabel = {
  CHECK_IN: "Check In", CHECK_OUT: "Check Out", START_OT: "Start OT", STOP_OT: "Stop OT",
} as const;
export type AttendanceAction = keyof typeof attendanceActionLabel;

const checkoutEvent = "tavattam:attendance-checkout";

export function isClosedCheckout(error: unknown) {
  return error instanceof ApiClientError &&
    ["NOT_CHECKED_IN", "ATTENDANCE_SESSION_CLOSED"].includes(error.code);
}

export function notifyAttendanceCheckout() {
  notifyAttendanceChanged();
  window.dispatchEvent(new Event(checkoutEvent));
}

export function notifyAttendanceChanged() {
  window.dispatchEvent(new Event("tavattam:attendance-updated"));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(checkoutEvent);
    channel.postMessage(null);
    channel.close();
  }
}

export function watchAttendanceCheckout(refresh: () => void) {
  const channel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(checkoutEvent);
  window.addEventListener(checkoutEvent, refresh);
  if (channel) channel.onmessage = refresh;
  return () => {
    window.removeEventListener(checkoutEvent, refresh);
    channel?.close();
  };
}

export function watchAttendanceState(refresh: () => void) {
  const channel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(checkoutEvent);
  window.addEventListener("tavattam:attendance-updated", refresh);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  if (channel) channel.onmessage = refresh;
  return () => {
    window.removeEventListener("tavattam:attendance-updated", refresh);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
    channel?.close();
  };
}

export function scheduleAttendanceRefresh(refreshAt: string | undefined, refresh: () => void) {
  const remaining = refreshAt ? Date.parse(refreshAt) - Date.now() : 0;
  // Refresh early periodically after a network failure or an external punch,
  // and at the exact boundary when it falls before the next poll.
  const poll = window.setInterval(refresh, 30_000);
  const boundary = remaining > 0 && remaining <= 30_000 ? window.setTimeout(refresh, remaining + 100) : undefined;
  return () => {
    window.clearInterval(poll);
    window.clearTimeout(boundary);
  };
}
