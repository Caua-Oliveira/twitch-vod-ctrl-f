/**
 * Pure timestamp and Twitch VOD URL utilities.
 */

/**
 * Formats a non-negative number of seconds as HH:MM:SS (or MM:SS if under an hour
 * when `alwaysIncludeHours` is false).
 */
export function formatTimestamp(totalSeconds, { alwaysIncludeHours = true } = {}) {
  const clamped = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;

  const pad = (n) => String(n).padStart(2, "0");
  if (alwaysIncludeHours || hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Formats seconds into Twitch's `?t=1h23m45s` query parameter format.
 */
export function formatTwitchOffsetParam(totalSeconds) {
  const clamped = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  return `${hours}h${minutes}m${seconds}s`;
}

/**
 * Builds a clickable Twitch VOD URL pointing directly to a timestamp.
 */
export function buildVodTimestampUrl(videoId, totalSeconds) {
  const cleanId = String(videoId || "").trim();
  return `https://www.twitch.tv/videos/${cleanId}?t=${formatTwitchOffsetParam(totalSeconds)}`;
}

/**
 * Parses a timestamp string like "01:42:15", "42:15", or "1h42m15s" into integer seconds.
 * Returns null if the string cannot be parsed.
 */
export function parseTimestampToSeconds(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.floor(value));
  }
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }

  const colonMatch = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (colonMatch) {
    const first = Number.parseInt(colonMatch[1], 10);
    const second = Number.parseInt(colonMatch[2], 10);
    const third = colonMatch[3] !== undefined ? Number.parseInt(colonMatch[3], 10) : null;
    if (third !== null) {
      return first * 3600 + second * 60 + third;
    }
    return first * 60 + second;
  }

  const hmsMatch = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i);
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const hours = Number.parseInt(hmsMatch[1] || "0", 10);
    const minutes = Number.parseInt(hmsMatch[2] || "0", 10);
    const seconds = Number.parseInt(hmsMatch[3] || "0", 10);
    return hours * 3600 + minutes * 60 + seconds;
  }

  return null;
}

/**
 * Extracts a numeric Twitch VOD ID from a twitch.tv URL, or returns null if not on a VOD page.
 * Handles both `/videos/<id>` and `/<channel>/video/<id>`.
 */
export function extractVodIdFromUrl(url) {
  if (typeof url !== "string") {
    return null;
  }
  try {
    const parsed = new URL(url);
    if (!/(^|\.)twitch\.tv$/i.test(parsed.hostname)) {
      return null;
    }
    const standardMatch = parsed.pathname.match(/^\/videos\/(\d+)(?:\/|$)/);
    if (standardMatch) {
      return standardMatch[1];
    }
    const legacyMatch = parsed.pathname.match(/^\/[^/]+\/video\/(\d+)(?:\/|$)/);
    if (legacyMatch) {
      return legacyMatch[1];
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Formats a compact duration label like "4h 13m" or "42m".
 */
export function formatDurationCompact(totalSeconds) {
  const clamped = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}
