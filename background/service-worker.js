/**
 * Manifest V3 background script for VOD Ctrl+F (cross-browser: Firefox & Chromium).
 *
 * Orchestrates Twitch GQL chat indexing (Smart Scan + incremental gap-filling Full Chat),
 * IndexedDB caching with automatic daily expiration, and instant local keyword/user search.
 */

import {
  clearVodCache,
  deleteCachedVod,
  getCachedVod,
  listCachedVods,
  pruneExpiredVods,
  saveCachedVod
} from "../src/cache-store.js";
import {
  searchMessagesByKeyword,
  searchMessagesByUser
} from "../src/chat-processor.js";
import {
  ALARM_NAMES,
  DEFAULT_SETTINGS,
  PORT_NAME,
  SCAN_MODES,
  STORAGE_KEYS
} from "../src/constants.js";
import { fetchVideoMetadata, fetchVodChat } from "../src/twitch-gql.js";

// -----------------------------------------------------------------------------
// Settings & Automatic Cache Cleanup
// -----------------------------------------------------------------------------

async function getSettings() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return {
    ...DEFAULT_SETTINGS,
    ...(stored?.[STORAGE_KEYS.SETTINGS] || {})
  };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };

  next.scanMode = next.scanMode === SCAN_MODES.FULL ? SCAN_MODES.FULL : SCAN_MODES.SMART;
  next.leadInSeconds = Math.max(0, Math.min(120, Math.floor(Number(next.leadInSeconds) || 0)));

  const expiryRaw = Number(next.cacheExpiryHours);
  next.cacheExpiryHours =
    Number.isFinite(expiryRaw) && expiryRaw >= 0
      ? Math.min(720, Math.floor(expiryRaw))
      : DEFAULT_SETTINGS.cacheExpiryHours;

  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  await ensureCleanupAlarm();
  if (next.cacheExpiryHours > 0) {
    await runCacheCleanup(next);
  }
  return next;
}

function getCacheMaxAgeMs(settings) {
  const hours = Number(settings?.cacheExpiryHours) || 0;
  return hours > 0 ? hours * 60 * 60 * 1000 : 0;
}

async function ensureCleanupAlarm() {
  try {
    if (!chrome.alarms?.create) return;
    await chrome.alarms.create(ALARM_NAMES.CACHE_CLEANUP, { periodInMinutes: 60 });
  } catch {
    // Ignore if alarms API is unavailable in a restricted context
  }
}

async function runCacheCleanup(settingsOverride = null) {
  try {
    const settings = settingsOverride || (await getSettings());
    const maxAgeMs = getCacheMaxAgeMs(settings);
    if (maxAgeMs > 0) {
      await pruneExpiredVods(maxAgeMs);
    }
  } catch {
    // Best-effort background cleanup
  }
}

chrome.runtime.onInstalled?.addListener(() => {
  ensureCleanupAlarm();
  runCacheCleanup();
});

chrome.runtime.onStartup?.addListener(() => {
  ensureCleanupAlarm();
  runCacheCleanup();
});

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm?.name === ALARM_NAMES.CACHE_CLEANUP) {
    runCacheCleanup();
  }
});

ensureCleanupAlarm();

// -----------------------------------------------------------------------------
// VOD Indexing & Search Orchestration
// -----------------------------------------------------------------------------

function summarizeCachedVod(record) {
  if (!record) return null;
  return {
    videoId: record.videoId,
    title: record.metadata?.title || "Untitled VOD",
    channelName: record.metadata?.channelName || "Unknown",
    lengthSeconds: record.metadata?.lengthSeconds || 0,
    chaptersCount: Array.isArray(record.metadata?.chapters) ? record.metadata.chapters.length : 0,
    messageCount: Array.isArray(record.messages) ? record.messages.length : 0,
    scanMode: record.scanMode || SCAN_MODES.SMART,
    gapCount: Array.isArray(record.gaps) ? record.gaps.length : 0,
    indexedAt: record.indexedAt || 0
  };
}

/**
 * Ensures the VOD chat is indexed in IndexedDB, reusing cached messages and filling
 * only skipped Smart Scan gaps when upgrading to Full Chat.
 */
async function ensureVodIndexed({
  videoId,
  requestedScanMode,
  forceReindex,
  maxAgeMs,
  requestId,
  signal,
  post
}) {
  const existingCached = await getCachedVod(videoId, { maxAgeMs });
  if (existingCached && !forceReindex) {
    return { cached: existingCached, isIncrementalUpgrade: false };
  }

  const isIncrementalUpgrade =
    Boolean(existingCached) &&
    forceReindex &&
    requestedScanMode === SCAN_MODES.FULL &&
    existingCached.scanMode === SCAN_MODES.SMART &&
    Array.isArray(existingCached.gaps);

  let metadata = isIncrementalUpgrade ? existingCached.metadata : null;
  if (!metadata) {
    post({
      type: "PROGRESS",
      requestId,
      phase: "metadata",
      percent: 2,
      messageCount: 0,
      statusText: "Loading VOD details from Twitch..."
    });
    metadata = await fetchVideoMetadata(videoId, { signal });
  }

  const existingMessages = isIncrementalUpgrade ? existingCached.messages || [] : [];
  const existingGaps = isIncrementalUpgrade ? existingCached.gaps : null;

  post({
    type: "PROGRESS",
    requestId,
    phase: "chat",
    percent: 5,
    messageCount: existingMessages.length,
    metadata,
    statusText: isIncrementalUpgrade
      ? `Reusing ${existingMessages.length.toLocaleString()} cached msgs · filling ${existingGaps.length} skipped gaps...`
      : requestedScanMode === SCAN_MODES.FULL
        ? "Downloading full VOD chat replay..."
        : "Running fast Smart Scan across VOD chat..."
  });

  const chatResult = await fetchVodChat(videoId, {
    lengthSeconds: metadata.lengthSeconds,
    scanMode: requestedScanMode,
    existingMessages,
    existingGaps,
    signal,
    onProgress: (progress) => {
      const statusText = progress.rateLimited
        ? `Paused briefly for Twitch rate limit (${progress.messageCount.toLocaleString()} msgs loaded)...`
        : progress.fillingGaps
          ? `Filling gaps for Full Chat: ${progress.messageCount.toLocaleString()} msgs (${progress.percent}%)`
          : `Indexing chat: ${progress.messageCount.toLocaleString()} messages (${progress.percent}%)`;

      post({
        type: "PROGRESS",
        requestId,
        phase: "chat",
        percent: Math.max(5, Math.min(95, progress.percent)),
        messageCount: progress.messageCount,
        rateLimited: progress.rateLimited,
        metadata,
        statusText
      });
    }
  });

  if (chatResult.messages.length === 0) {
    throw new Error(
      "No chat replay was found for this VOD. It may be an upload, have chat disabled, or require subscriber access."
    );
  }

  const saved = await saveCachedVod({
    videoId,
    metadata,
    messages: chatResult.messages,
    gaps: chatResult.gaps,
    scanMode: chatResult.scanMode
  });

  post({
    type: "VOD_INDEXED",
    requestId,
    cached: summarizeCachedVod(saved)
  });

  return { cached: saved, isIncrementalUpgrade };
}

/**
 * Executes a local Keyword or User search over cached chat messages and returns
 * the response payload for the drawer UI.
 */
function buildSearchPayload({ cached, message, query, searchType, requestId, settings }) {
  const lengthSeconds = cached.metadata?.lengthSeconds || 0;
  const summary = summarizeCachedVod(cached);

  if (searchType === "user") {
    const exactMatch = message.exactUsername !== false;
    const userResult = searchMessagesByUser(cached.messages, query, {
      exactMatch,
      lengthSeconds
    });

    return {
      type: "SEARCH_RESULT",
      requestId,
      searchType: "user",
      query,
      exactUsername: exactMatch,
      cached: summary,
      overview: userResult.overview,
      totalHits: userResult.totalHits,
      displayedHits: userResult.displayedHits,
      matchedAuthors: userResult.matchedAuthors,
      timelineBuckets: userResult.timelineBuckets,
      matches: [],
      individualMessages: userResult.individualMessages,
      leadInSeconds: settings.leadInSeconds
    };
  }

  const collapseWindowSeconds =
    message.collapseWindowSeconds !== undefined
      ? Math.max(0, Math.floor(Number(message.collapseWindowSeconds) || 0))
      : 30;
  const sortBy = message.sortBy === "time" ? "time" : "mentions";

  const keywordResult = searchMessagesByKeyword(cached.messages, query, {
    wholeWord: Boolean(message.wholeWord),
    sortBy,
    collapseWindowSeconds,
    lengthSeconds
  });

  return {
    type: "SEARCH_RESULT",
    requestId,
    searchType: "keyword",
    query,
    wholeWord: Boolean(message.wholeWord),
    sortBy,
    collapseWindowSeconds: keywordResult.collapseWindowSeconds,
    cached: summary,
    overview: keywordResult.overview,
    totalHits: keywordResult.totalHits,
    displayedHits: keywordResult.displayedHits,
    terms: keywordResult.terms,
    timelineBuckets: keywordResult.timelineBuckets,
    matches: keywordResult.matches,
    individualMessages: keywordResult.individualMessages,
    leadInSeconds: settings.leadInSeconds
  };
}

// -----------------------------------------------------------------------------
// Extension Message & Port Listeners
// -----------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message?.type) {
      case "GET_SETTINGS":
        return { ok: true, settings: await getSettings() };

      case "SAVE_SETTINGS":
        return { ok: true, settings: await saveSettings(message.payload || {}) };

      case "LIST_CACHE":
        await runCacheCleanup();
        return { ok: true, items: await listCachedVods() };

      case "DELETE_CACHE_ITEM":
        await deleteCachedVod(message.videoId);
        return { ok: true, items: await listCachedVods() };

      case "CLEAR_CACHE":
        await clearVodCache();
        return { ok: true, items: [] };

      default:
        return { ok: false, error: `Unknown message type: ${message?.type}` };
    }
  })()
    .then(sendResponse)
    .catch((err) => {
      sendResponse({ ok: false, error: err?.message || "Unexpected extension error." });
    });

  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;

  let activeController = null;
  let disconnected = false;

  const safePost = (payload) => {
    if (disconnected) return;
    try {
      port.postMessage(payload);
    } catch {
      disconnected = true;
    }
  };

  const abortActive = () => {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  };

  port.onDisconnect.addListener(() => {
    disconnected = true;
    abortActive();
  });

  port.onMessage.addListener(async (message) => {
    const requestId = message?.requestId || null;

    if (message?.type === "CANCEL") {
      abortActive();
      safePost({ type: "CANCELLED", requestId });
      return;
    }

    if (message?.type === "GET_VOD_STATUS") {
      try {
        const settings = await getSettings();
        const maxAgeMs = getCacheMaxAgeMs(settings);
        const cached = message.videoId
          ? await getCachedVod(message.videoId, { maxAgeMs })
          : null;
        safePost({
          type: "VOD_STATUS",
          requestId,
          videoId: message.videoId,
          cached: summarizeCachedVod(cached),
          settings
        });
      } catch (err) {
        safePost({
          type: "ERROR",
          requestId,
          error: err?.message || "Failed to read VOD status."
        });
      }
      return;
    }

    if (message?.type !== "INDEX_AND_SEARCH" && message?.type !== "INDEX_ONLY") {
      return;
    }

    abortActive();
    const controller = new AbortController();
    activeController = controller;
    const { signal } = controller;

    const videoId = String(message.videoId || "").replace(/\D/g, "");
    const query = String(message.query || "").trim();
    const searchType = message.searchType === "user" ? "user" : "keyword";
    const forceReindex = Boolean(message.forceReindex);

    try {
      const settings = await getSettings();
      const maxAgeMs = getCacheMaxAgeMs(settings);
      const requestedScanMode =
        message.scanMode === SCAN_MODES.FULL || message.scanMode === SCAN_MODES.SMART
          ? message.scanMode
          : settings.scanMode;

      if (message.type === "INDEX_AND_SEARCH" && !query) {
        throw new Error(
          searchType === "user"
            ? "Enter a Twitch username to find their messages."
            : "Enter a keyword or phrase to search this VOD."
        );
      }

      const { cached, isIncrementalUpgrade } = await ensureVodIndexed({
        videoId,
        requestedScanMode,
        forceReindex,
        maxAgeMs,
        requestId,
        signal,
        post: safePost
      });

      if (message.type === "INDEX_ONLY") {
        safePost({
          type: "INDEX_COMPLETE",
          requestId,
          cached: summarizeCachedVod(cached),
          reusedSmartScan: isIncrementalUpgrade
        });
        return;
      }

      safePost({
        type: "PROGRESS",
        requestId,
        phase: "searching",
        percent: 96,
        messageCount: cached.messages.length,
        statusText:
          searchType === "user"
            ? "Finding messages from user..."
            : "Searching downloaded chat messages..."
      });

      safePost(
        buildSearchPayload({ cached, message, query, searchType, requestId, settings })
      );
    } catch (err) {
      if (err?.name === "AbortError" || signal.aborted) {
        safePost({ type: "CANCELLED", requestId });
        return;
      }
      safePost({
        type: "ERROR",
        requestId,
        error: err?.message || "Something went wrong during VOD search."
      });
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  });
});
