const TIMEZONE_KOLKATA = "Asia/Kolkata";

/**
 * Returns today's date formatted as YYYY-MM-DD in Asia/Kolkata timezone.
 */
export function getKolkataTodayIso(): string {
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIMEZONE_KOLKATA,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(now);
}

/**
 * Converts a Date object or timestamp into an ISO-8601 UTC string.
 */
export function toIsoUtcString(date: Date = new Date()): string {
  return date.toISOString();
}

/**
 * Checks if current Kolkata time has passed the configured cutoff time (e.g. "22:00").
 */
export function isPastCutoff(cutoffHhMm = "22:00"): boolean {
  try {
    const parts = (cutoffHhMm || "22:00").split(":");
    if (parts.length !== 2) return false;
    const cutoffHour = parseInt(parts[0], 10);
    const cutoffMin = parseInt(parts[1], 10);

    const now = new Date();
    const kolkataParts = new Intl.DateTimeFormat("en-US", {
      timeZone: TIMEZONE_KOLKATA,
      hour: "numeric",
      minute: "numeric",
      hour12: false,
    }).formatToParts(now);

    let currentHour = 0;
    let currentMin = 0;
    for (const part of kolkataParts) {
      if (part.type === "hour") currentHour = parseInt(part.value, 10);
      if (part.type === "minute") currentMin = parseInt(part.value, 10);
    }

    if (currentHour > cutoffHour) return true;
    if (currentHour === cutoffHour && currentMin >= cutoffMin) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Formats ISO string or Date into readable 12-hour display time (e.g. "09:30 AM").
 */
export function formatDisplayTime(dateOrIso: Date | string): string {
  try {
    const date = typeof dateOrIso === "string" ? new Date(dateOrIso) : dateOrIso;
    return new Intl.DateTimeFormat("en-US", {
      timeZone: TIMEZONE_KOLKATA,
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    }).format(date);
  } catch {
    return String(dateOrIso);
  }
}
