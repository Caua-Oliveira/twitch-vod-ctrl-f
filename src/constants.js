/**
 * Shared constants, API defaults, and storage identifiers for VOD Ctrl+F.
 */

export const TWITCH_GQL_ENDPOINT = "https://gql.twitch.tv/gql";

// Public Twitch web Client-ID used for reading public VOD metadata and chapters.
export const TWITCH_WEB_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";

// Public Client-ID and persisted query hash used for VideoCommentsByOffsetOrCursor.
export const TWITCH_CHAT_CLIENT_ID = "kd1unb4b3q4t58fwlpcbzcbnm76a8fp";
export const TWITCH_COMMENTS_OPERATION_NAME = "VideoCommentsByOffsetOrCursor";
export const TWITCH_COMMENTS_SHA256 =
  "b70a3591ff0f4e0313d126c6a1502d79a1c02baebb288227c582044aa76adf6a";

export const DEFAULT_SETTINGS = Object.freeze({
  scanMode: "smart", // "smart" (~20s adaptive scan) | "full" (100% exhaustive chat)
  leadInSeconds: 15, // Jump slightly earlier because chat reacts after the streamer speaks
  cacheExpiryHours: 24 // Automatically delete cached VODs older than 24h (0 = manual only)
});

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: "vodCtrlF_settings"
});

export const ALARM_NAMES = Object.freeze({
  CACHE_CLEANUP: "vod-ctrl-f-cache-cleanup"
});

export const PORT_NAME = "vod-ctrl-f-port";

export const SCAN_MODES = Object.freeze({
  SMART: "smart",
  FULL: "full"
});

// Twitch limits comment queries to ~100 ops / ~10s per IP and responds with an empty
// HTTP 200 page when throttled. Staying under ~8.5 req/s avoids hitting the cliff.
export const TWITCH_RATE_LIMIT = Object.freeze({
  MAX_REQUESTS_PER_SECOND: 8.5,
  BURST_CAPACITY: 10,
  CONCURRENCY: 5,
  RATE_LIMIT_WAIT_MS: 10500,
  MAX_RATE_LIMIT_RETRIES: 6,
  SMART_SCAN_TARGET_PROBES: 180,
  MIN_SMART_STEP_SECONDS: 30
});

export const CACHE_CONFIG = Object.freeze({
  DB_NAME: "vod-ctrl-f-cache",
  DB_VERSION: 1,
  STORE_NAME: "vods",
  MAX_CACHED_VODS: 12
});
