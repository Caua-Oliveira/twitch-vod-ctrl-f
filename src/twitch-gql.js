/**
 * Twitch GraphQL client for fetching VOD metadata, chapter markers, and chat replay.
 *
 * Supports:
 * - Gap-aware Smart Scan (~15-22s adaptive scan; automatically detects 100% completion
 *   on quieter streams and records exact skipped gaps on busy streams).
 * - Incremental Full Chat upgrade that reuses cached Smart Scan messages and only
 *   downloads the skipped gaps.
 * - Token-bucket rate limiting and silent HTTP 200 empty-page retry handling.
 */

import {
  SCAN_MODES,
  TWITCH_CHAT_CLIENT_ID,
  TWITCH_COMMENTS_OPERATION_NAME,
  TWITCH_COMMENTS_SHA256,
  TWITCH_GQL_ENDPOINT,
  TWITCH_RATE_LIMIT,
  TWITCH_WEB_CLIENT_ID
} from "./constants.js";

/**
 * Sleeps for `ms` milliseconds while respecting an optional AbortSignal.
 */
function sleep(ms, signal) {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timer);
      reject(createAbortError());
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function createAbortError() {
  const err = new Error("Operation cancelled");
  err.name = "AbortError";
  return err;
}

/**
 * Smooth async token-bucket rate limiter so parallel slice workers stay below
 * Twitch's IP rate-limit window without stalling unnecessarily.
 */
export class TokenBucketRateLimiter {
  constructor(requestsPerSecond, burstCapacity = Math.ceil(requestsPerSecond)) {
    this.ratePerMs = requestsPerSecond / 1000;
    this.capacity = Math.max(1, burstCapacity);
    this.tokens = this.capacity;
    this.lastRefill = Date.now();
    this.queue = Promise.resolve();
  }

  acquire(signal) {
    const task = this.queue.then(async () => {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const now = Date.now();
      const elapsed = Math.max(0, now - this.lastRefill);
      this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.ratePerMs);
      this.lastRefill = now;

      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }

      const waitMs = Math.ceil((1 - this.tokens) / this.ratePerMs);
      await sleep(waitMs, signal);
      this.tokens = 0;
      this.lastRefill = Date.now();
    });

    // Keep the chain alive even if one waiter is aborted.
    this.queue = task.catch(() => {});
    return task;
  }
}

/**
 * Fetches public VOD metadata (title, duration, channel, game) and official chapter markers.
 */
export async function fetchVideoMetadata(videoId, { fetchImpl = fetch, signal } = {}) {
  const cleanId = String(videoId || "").replace(/\D/g, "");
  if (!cleanId) {
    throw new Error("Invalid Twitch VOD ID.");
  }

  const query = `query {
    video(id: "${cleanId}") {
      id
      title
      lengthSeconds
      createdAt
      owner {
        id
        displayName
        login
      }
      game {
        displayName
      }
      moments(first: 50, momentRequestType: VIDEO_CHAPTER_MARKERS) {
        edges {
          node {
            positionMilliseconds
            durationMilliseconds
            description
            details {
              ... on GameChangeMomentDetails {
                game {
                  displayName
                }
              }
            }
          }
        }
      }
    }
  }`;

  const response = await fetchImpl(TWITCH_GQL_ENDPOINT, {
    method: "POST",
    headers: {
      "Client-ID": TWITCH_WEB_CLIENT_ID,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ query, variables: {} }),
    signal
  });

  if (!response.ok) {
    throw new Error(`Twitch metadata request failed (HTTP ${response.status}).`);
  }

  const payload = await response.json();
  const video = payload?.data?.video;
  if (!video) {
    throw new Error(
      "Could not load this Twitch VOD. It may be deleted, private, or subscriber-only."
    );
  }

  const chapters = (video.moments?.edges || [])
    .map((edge) => {
      const node = edge?.node;
      if (!node) return null;
      const startSeconds = Math.max(0, Math.floor((node.positionMilliseconds || 0) / 1000));
      const name =
        node.details?.game?.displayName ||
        node.description ||
        "Chapter";
      return {
        startSeconds,
        name: String(name).trim()
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.startSeconds - b.startSeconds);

  return {
    id: String(video.id || cleanId),
    title: video.title || "Untitled VOD",
    lengthSeconds: Number(video.lengthSeconds) || 0,
    createdAt: video.createdAt || null,
    channelName: video.owner?.displayName || video.owner?.login || "Unknown",
    channelLogin: video.owner?.login || "",
    gameName: video.game?.displayName || "",
    chapters
  };
}

/**
 * Converts a raw Twitch GQL VideoComment node into a compact normalized message object.
 */
export function parseCommentNode(node) {
  if (!node || typeof node.contentOffsetSeconds !== "number") {
    return null;
  }

  const fragments = Array.isArray(node.message?.fragments)
    ? node.message.fragments
    : [];

  let fullText = "";
  let plainText = "";

  for (const fragment of fragments) {
    const piece = typeof fragment?.text === "string" ? fragment.text : "";
    fullText += piece;
    if (!fragment?.emote) {
      plainText += piece;
    }
  }

  const trimmedFull = fullText.trim();
  if (!trimmedFull) {
    return null;
  }

  const login = String(node.commenter?.login || "").trim();
  const displayName = String(node.commenter?.displayName || login || "viewer").trim();

  return {
    id: String(node.id || `${node.contentOffsetSeconds}-${trimmedFull.slice(0, 16)}`),
    offset: Math.max(0, Math.floor(node.contentOffsetSeconds)),
    author: displayName,
    authorLogin: login || displayName.toLowerCase(),
    text: trimmedFull,
    plainText: plainText.replace(/\s+/g, " ").trim()
  };
}

/**
 * Fetches one page of VOD comments either by contentOffsetSeconds or by pagination cursor.
 */
async function fetchCommentPage(videoId, { offsetSeconds, cursor }, { fetchImpl, signal }) {
  const variables = { videoID: String(videoId) };
  if (cursor) {
    variables.cursor = cursor;
  } else {
    variables.contentOffsetSeconds = Math.max(0, Math.floor(offsetSeconds || 0));
  }

  const response = await fetchImpl(TWITCH_GQL_ENDPOINT, {
    method: "POST",
    headers: {
      "Client-ID": TWITCH_CHAT_CLIENT_ID,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      operationName: TWITCH_COMMENTS_OPERATION_NAME,
      variables,
      extensions: {
        persistedQuery: {
          version: 1,
          sha256Hash: TWITCH_COMMENTS_SHA256
        }
      }
    }),
    signal
  });

  if (!response.ok) {
    throw new Error(`Twitch chat request failed (HTTP ${response.status}).`);
  }

  return response.json();
}

/**
 * Checks whether Twitch is actively rate-limiting comment queries by batching a
 * real request with an invalid-cursor probe.
 */
async function probeIsRateLimited(videoId, offsetSeconds, { fetchImpl, signal }) {
  try {
    const response = await fetchImpl(TWITCH_GQL_ENDPOINT, {
      method: "POST",
      headers: {
        "Client-ID": TWITCH_CHAT_CLIENT_ID,
        "Content-Type": "application/json"
      },
      body: JSON.stringify([
        {
          operationName: TWITCH_COMMENTS_OPERATION_NAME,
          variables: {
            videoID: String(videoId),
            contentOffsetSeconds: Math.max(0, Math.floor(offsetSeconds || 0))
          },
          extensions: {
            persistedQuery: {
              version: 1,
              sha256Hash: TWITCH_COMMENTS_SHA256
            }
          }
        },
        {
          operationName: TWITCH_COMMENTS_OPERATION_NAME,
          variables: {
            videoID: String(videoId),
            cursor: "invalid_probe_cursor_vod_ctrl_f"
          },
          extensions: {
            persistedQuery: {
              version: 1,
              sha256Hash: TWITCH_COMMENTS_SHA256
            }
          }
        }
      ]),
      signal
    });

    if (!response.ok) {
      return true;
    }

    const batch = await response.json();
    if (!Array.isArray(batch) || batch.length < 2) {
      return false;
    }
    const probeResult = batch[1];
    const hasProbeError = Array.isArray(probeResult?.errors) && probeResult.errors.length > 0;
    const probeVideoMissing = probeResult?.data?.video?.comments === null;
    return !(hasProbeError || probeVideoMissing);
  } catch (err) {
    if (err?.name === "AbortError") {
      throw err;
    }
    return false;
  }
}

/**
 * Downloads VOD chat replay messages using either:
 * - "smart": Adaptive multi-slice sampling (~180 probes max). Records any skipped gaps
 *            so upgrading to Full Chat later only fills the missing intervals; if zero
 *            gaps were skipped, automatically reports `scanMode: "full"`.
 * - "full":  100% exhaustive download. When `existingMessages` and `existingGaps` from a
 *            prior Smart Scan are passed, reuses all existing messages and only downloads
 *            the skipped gaps.
 */
export async function fetchVodChat(
  videoId,
  {
    lengthSeconds = 0,
    scanMode = SCAN_MODES.SMART,
    existingMessages = [],
    existingGaps = null,
    fetchImpl = fetch,
    signal,
    onProgress,
    rateLimitConfig = TWITCH_RATE_LIMIT
  } = {}
) {
  const cleanId = String(videoId || "").replace(/\D/g, "");
  if (!cleanId) {
    throw new Error("Invalid Twitch VOD ID.");
  }

  const effectiveLength = Math.max(0, Math.floor(lengthSeconds));
  const limiter = new TokenBucketRateLimiter(
    rateLimitConfig.MAX_REQUESTS_PER_SECOND,
    rateLimitConfig.BURST_CAPACITY
  );

  // Seed deduplication map with any cached Smart Scan messages we are reusing.
  const dedupedById = new Map();
  if (Array.isArray(existingMessages)) {
    for (const msg of existingMessages) {
      if (msg?.id) {
        dedupedById.set(msg.id, msg);
      }
    }
  }
  const reusedCount = dedupedById.size;

  let requestsCompleted = 0;
  let receivedAnyComments = dedupedById.size > 0;
  let confirmedNoChat = false;
  let noChatProbePromise = null;
  let activeRateLimitWaits = 0;

  async function confirmNoChatOnce(offset) {
    if (receivedAnyComments) return false;
    if (confirmedNoChat) return true;
    if (!noChatProbePromise) {
      noChatProbePromise = (async () => {
        const isLimited = await probeIsRateLimited(cleanId, offset, { fetchImpl, signal });
        if (!isLimited && !receivedAnyComments) {
          confirmedNoChat = true;
        }
        return confirmedNoChat;
      })().finally(() => {
        noChatProbePromise = null;
      });
    }
    return noChatProbePromise;
  }

  async function fetchPageWithRetry(requestParams, currentOffsetForLog, emitCurrentProgress) {
    let networkErrors = 0;
    let nullErrors = 0;
    let rateLimitRetries = 0;

    while (true) {
      if (signal?.aborted) {
        throw createAbortError();
      }

      await limiter.acquire(signal);

      let payload;
      try {
        payload = await fetchCommentPage(cleanId, requestParams, { fetchImpl, signal });
        requestsCompleted += 1;
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        networkErrors += 1;
        if (networkErrors > 6) {
          throw err;
        }
        await sleep(800 * networkErrors, signal);
        continue;
      }

      const commentPage = payload?.data?.video?.comments;
      if (!commentPage || !Array.isArray(commentPage.edges)) {
        const gqlError = payload?.errors?.[0]?.message;
        if (gqlError && /PersistedQueryNotFound/i.test(gqlError)) {
          throw new Error(
            "Twitch updated its internal chat query hash (PersistedQueryNotFound). Extension needs a hash update."
          );
        }
        nullErrors += 1;
        if (nullErrors > 6) {
          throw new Error(
            gqlError || "Twitch returned repeated empty comment structures."
          );
        }
        await sleep(300 * nullErrors, signal);
        continue;
      }

      const edges = commentPage.edges;
      const hasNextPage = Boolean(commentPage.pageInfo?.hasNextPage);
      const hasPreviousPage = Boolean(commentPage.pageInfo?.hasPreviousPage);

      // A rate-limited response and a truly chatless VOD look identical: an empty
      // page with both hasNextPage and hasPreviousPage false.
      if (edges.length === 0 && !hasNextPage && !hasPreviousPage) {
        if (!receivedAnyComments && (await confirmNoChatOnce(currentOffsetForLog))) {
          return { edges: [], hasNextPage: false, emptyChat: true };
        }

        rateLimitRetries += 1;
        if (rateLimitRetries > rateLimitConfig.MAX_RATE_LIMIT_RETRIES) {
          throw new Error(
            "Twitch rate-limited chat requests for too long. Wait a minute and try again."
          );
        }

        activeRateLimitWaits += 1;
        emitCurrentProgress();
        try {
          await sleep(rateLimitConfig.RATE_LIMIT_WAIT_MS, signal);
        } finally {
          activeRateLimitWaits = Math.max(0, activeRateLimitWaits - 1);
          emitCurrentProgress();
        }
        continue;
      }

      if (edges.length > 0) {
        receivedAnyComments = true;
      }

      return { edges, hasNextPage, emptyChat: false };
    }
  }

  /**
   * Exhaustively paginates one contiguous interval (either a full slice or a skipped Smart Scan gap).
   */
  async function fillInterval(interval, onIntervalProgress, emitCurrentProgress) {
    let cursor = interval.cursor || null;
    let isFirst = !cursor;
    let latestOffset = interval.start - 1;
    const span = Number.isFinite(interval.end) ? Math.max(1, interval.end - interval.start) : 1;

    while (interval.runToEnd || latestOffset < interval.end) {
      const requestParams = isFirst
        ? { offsetSeconds: interval.start }
        : { cursor };

      const page = await fetchPageWithRetry(
        requestParams,
        Math.max(0, latestOffset),
        emitCurrentProgress
      );
      if (page.emptyChat || page.edges.length === 0) {
        break;
      }

      for (const edge of page.edges) {
        const parsed = parseCommentNode(edge?.node);
        if (!parsed) continue;
        if (parsed.offset > latestOffset) {
          latestOffset = parsed.offset;
        }
        if (parsed.offset >= interval.start && (interval.runToEnd || parsed.offset < interval.end)) {
          dedupedById.set(parsed.id, parsed);
        }
      }

      if (Number.isFinite(interval.end)) {
        const pct = Math.min(
          99,
          Math.max(0, Math.floor(((latestOffset - interval.start) / span) * 100))
        );
        onIntervalProgress(pct);
      }
      emitCurrentProgress();

      if (!page.hasNextPage) {
        break;
      }

      const lastCursor = page.edges[page.edges.length - 1]?.cursor;
      if (!lastCursor) {
        break;
      }

      cursor = lastCursor;
      isFirst = false;
    }

    onIntervalProgress(100);
    emitCurrentProgress();
  }

  // Case 1: Incremental Full Chat upgrade using recorded Smart Scan gaps.
  if (scanMode === SCAN_MODES.FULL && Array.isArray(existingGaps)) {
    const validGaps = existingGaps.filter(
      (g) => g && typeof g.start === "number" && (g.runToEnd || g.end > g.start)
    );

    if (validGaps.length === 0) {
      const sortedExisting = Array.from(dedupedById.values()).sort((a, b) => a.offset - b.offset);
      onProgress?.({
        percent: 100,
        messageCount: sortedExisting.length,
        requestsCompleted: 0,
        rateLimited: false,
        scanMode: SCAN_MODES.FULL,
        reusedCount
      });
      return {
        messages: sortedExisting,
        gaps: [],
        requestsCompleted: 0,
        scanMode: SCAN_MODES.FULL,
        smartStepSeconds: 0,
        reusedCount
      };
    }

    const gapProgress = new Array(validGaps.length).fill(0);
    let nextGapIdx = 0;

    function emitGapProgress() {
      if (typeof onProgress !== "function") return;
      const avg = Math.min(
        99,
        Math.round(gapProgress.reduce((sum, p) => sum + p, 0) / validGaps.length)
      );
      onProgress({
        percent: avg,
        messageCount: dedupedById.size,
        requestsCompleted,
        rateLimited: activeRateLimitWaits > 0,
        scanMode: SCAN_MODES.FULL,
        reusedCount,
        fillingGaps: true
      });
    }

    const workerCount = Math.min(rateLimitConfig.CONCURRENCY, validGaps.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextGapIdx;
        nextGapIdx += 1;
        if (idx >= validGaps.length) break;
        await fillInterval(
          validGaps[idx],
          (pct) => {
            gapProgress[idx] = pct;
          },
          emitGapProgress
        );
      }
    });

    await Promise.all(workers);

    const mergedMessages = Array.from(dedupedById.values()).sort((a, b) => a.offset - b.offset);
    onProgress?.({
      percent: 100,
      messageCount: mergedMessages.length,
      requestsCompleted,
      rateLimited: false,
      scanMode: SCAN_MODES.FULL,
      reusedCount
    });

    return {
      messages: mergedMessages,
      gaps: [],
      requestsCompleted,
      scanMode: SCAN_MODES.FULL,
      smartStepSeconds: 0,
      reusedCount
    };
  }

  // Case 2: Fresh Smart Scan or Full Chat across evenly-divided time slices.
  const concurrency = effectiveLength > 120 ? rateLimitConfig.CONCURRENCY : 1;
  const slices = [];
  if (effectiveLength <= 0 || concurrency === 1) {
    slices.push({ index: 0, start: 0, end: effectiveLength || Infinity, runToEnd: true });
  } else {
    const sliceWidth = Math.ceil(effectiveLength / concurrency);
    for (let i = 0; i < concurrency; i++) {
      const start = i * sliceWidth;
      if (start >= effectiveLength) break;
      const isLast = i === concurrency - 1;
      const end = isLast ? effectiveLength : Math.min(effectiveLength, (i + 1) * sliceWidth);
      slices.push({ index: i, start, end, runToEnd: isLast });
    }
  }

  const smartStepSeconds =
    scanMode === SCAN_MODES.SMART && effectiveLength > 0
      ? Math.max(
          rateLimitConfig.MIN_SMART_STEP_SECONDS,
          Math.ceil(effectiveLength / rateLimitConfig.SMART_SCAN_TARGET_PROBES)
        )
      : 0;

  const sliceProgress = new Array(slices.length).fill(0);
  const recordedGaps = [];

  function emitSliceProgress() {
    if (typeof onProgress !== "function") return;
    const avgPercent =
      slices.length > 0
        ? Math.min(
            99,
            Math.round(sliceProgress.reduce((sum, p) => sum + p, 0) / slices.length)
          )
        : 0;
    onProgress({
      percent: avgPercent,
      messageCount: dedupedById.size,
      requestsCompleted,
      rateLimited: activeRateLimitWaits > 0,
      scanMode,
      reusedCount
    });
  }

  async function processSmartSlice(slice) {
    const sliceSpan = Number.isFinite(slice.end) ? Math.max(1, slice.end - slice.start) : 1;
    let currentOffset = slice.start;
    let pendingCursor = null;

    while (slice.runToEnd || currentOffset < slice.end) {
      const requestParams = pendingCursor
        ? { cursor: pendingCursor }
        : { offsetSeconds: currentOffset };

      const page = await fetchPageWithRetry(requestParams, currentOffset, emitSliceProgress);
      if (page.emptyChat || page.edges.length === 0) {
        break;
      }

      let maxOffsetInPage = currentOffset;
      for (const edge of page.edges) {
        const parsed = parseCommentNode(edge?.node);
        if (!parsed) continue;
        if (parsed.offset > maxOffsetInPage) {
          maxOffsetInPage = parsed.offset;
        }
        if (parsed.offset >= slice.start && (slice.runToEnd || parsed.offset < slice.end)) {
          dedupedById.set(parsed.id, parsed);
        }
      }

      sliceProgress[slice.index] = Math.min(
        99,
        Math.floor(((maxOffsetInPage - slice.start) / sliceSpan) * 100)
      );
      emitSliceProgress();

      const lastCursor = page.edges[page.edges.length - 1]?.cursor || null;
      if (!page.hasNextPage || !lastCursor) {
        break;
      }

      if (!slice.runToEnd && maxOffsetInPage >= slice.end) {
        break;
      }

      const steppedNextOffset = currentOffset + smartStepSeconds;

      // If this page already reached past our step interval, no messages were skipped:
      // continue directly from its cursor for 100% coverage on quiet stretches.
      if (maxOffsetInPage + 1 >= steppedNextOffset) {
        pendingCursor = lastCursor;
        currentOffset = maxOffsetInPage;
      } else {
        // Record the exact skipped interval so "Load Full Chat" can fill ONLY this gap later.
        const gapEnd = slice.runToEnd && steppedNextOffset >= slice.end
          ? slice.end
          : Math.min(slice.end, steppedNextOffset);

        if (slice.runToEnd || gapEnd > maxOffsetInPage) {
          recordedGaps.push({
            start: maxOffsetInPage,
            end: gapEnd,
            cursor: lastCursor,
            runToEnd: Boolean(slice.runToEnd && steppedNextOffset >= slice.end)
          });
        }

        if (steppedNextOffset >= slice.end) {
          break;
        }
        pendingCursor = null;
        currentOffset = steppedNextOffset;
      }
    }

    sliceProgress[slice.index] = 100;
    emitSliceProgress();
  }

  await Promise.all(
    slices.map((slice) =>
      scanMode === SCAN_MODES.SMART && smartStepSeconds > 0 && Number.isFinite(slice.end)
        ? processSmartSlice(slice)
        : fillInterval(
            slice,
            (pct) => {
              sliceProgress[slice.index] = pct;
            },
            emitSliceProgress
          )
    )
  );

  recordedGaps.sort((a, b) => a.start - b.start);

  // If Smart Scan had zero skipped gaps, it already captured 100% of the VOD's chat!
  const effectiveScanMode =
    scanMode === SCAN_MODES.FULL || recordedGaps.length === 0
      ? SCAN_MODES.FULL
      : SCAN_MODES.SMART;

  const messages = Array.from(dedupedById.values()).sort((a, b) => a.offset - b.offset);

  onProgress?.({
    percent: 100,
    messageCount: messages.length,
    requestsCompleted,
    rateLimited: false,
    scanMode: effectiveScanMode,
    reusedCount
  });

  return {
    messages,
    gaps: effectiveScanMode === SCAN_MODES.FULL ? [] : recordedGaps,
    requestsCompleted,
    scanMode: effectiveScanMode,
    smartStepSeconds,
    reusedCount
  };
}
