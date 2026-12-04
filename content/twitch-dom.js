/**
 * Twitch DOM and formatting utilities used by the content script.
 *
 * Isolating Twitch-specific selectors here keeps maintenance simple if Twitch
 * changes its chat sidebar markup in the future.
 */

(() => {
  function extractVodIdFromUrl(url) {
    try {
      const parsed = new URL(url);
      if (!/(^|\.)twitch\.tv$/i.test(parsed.hostname)) return null;
      const standard = parsed.pathname.match(/^\/videos\/(\d+)(?:\/|$)/);
      if (standard) return standard[1];
      const legacy = parsed.pathname.match(/^\/[^/]+\/video\/(\d+)(?:\/|$)/);
      if (legacy) return legacy[1];
      return null;
    } catch {
      return null;
    }
  }

  function formatTimestamp(totalSeconds) {
    const clamped = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hours = Math.floor(clamped / 3600);
    const minutes = Math.floor((clamped % 3600) / 60);
    const seconds = clamped % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }

  function formatCompactSpan(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (hours > 0) return `${hours}h ${mins}m`;
    if (mins > 0) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
    return `${rem}s`;
  }

  function formatTwitchOffset(totalSeconds) {
    const clamped = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hours = Math.floor(clamped / 3600);
    const minutes = Math.floor((clamped % 3600) / 60);
    const seconds = clamped % 60;
    return `${hours}h${minutes}m${seconds}s`;
  }

  function buildVodUrl(videoId, totalSeconds) {
    return `https://www.twitch.tv/videos/${videoId}?t=${formatTwitchOffset(totalSeconds)}`;
  }

  /**
   * Locates Twitch's VOD chat header bar so our button can dock on its empty right edge.
   */
  function findVodChatHeader() {
    const directSelectors = [
      ".video-chat__header",
      '[data-a-target="video-chat-header"]',
      ".stream-chat-header",
      '[class*="video-chat__header"]',
      '[class*="chat-header"]'
    ];

    for (const selector of directSelectors) {
      const el = document.querySelector(selector);
      if (el) {
        const rect = el.getBoundingClientRect();
        if (rect.width >= 180 && rect.height >= 28 && rect.height <= 80) {
          return el;
        }
      }
    }

    const collapseBtn = document.querySelector(
      '[data-a-target="right-column__toggle-collapse-btn"]'
    );
    if (collapseBtn) {
      const rightCol = collapseBtn.closest(
        ".right-column, .channel-root__right-column, aside, [data-test-selector='right-column']"
      );
      if (rightCol && rightCol.getBoundingClientRect().width >= 180) {
        const candidate =
          rightCol.querySelector("header, [role='heading']")?.closest("div") ||
          rightCol.firstElementChild;
        if (candidate) {
          const rect = candidate.getBoundingClientRect();
          if (rect.width >= 180 && rect.height >= 28 && rect.height <= 80) {
            return candidate;
          }
        }
      }
    }

    return null;
  }

  /**
   * Seeks the largest visible HTML5 <video> element on the VOD page to `targetSeconds`.
   */
  function seekVodPlayer(targetSeconds) {
    const clamped = Math.max(0, Math.floor(Number(targetSeconds) || 0));
    const videos = Array.from(document.querySelectorAll("video"));
    const video = videos.sort((a, b) => {
      const aRect = a.getBoundingClientRect();
      const bRect = b.getBoundingClientRect();
      return bRect.width * bRect.height - aRect.width * aRect.height;
    })[0];

    if (!video) {
      return { ok: false, error: "Could not find the Twitch video player. Use Copy Link instead." };
    }

    try {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
      const safeTarget = duration !== null ? Math.min(clamped, Math.max(0, duration - 1)) : clamped;
      video.currentTime = safeTarget;
      if (video.paused) {
        video.play().catch(() => {});
      }
      return { ok: true, targetSeconds: safeTarget };
    } catch {
      return { ok: false, error: "Unable to seek player directly. Try the Copy Link button." };
    }
  }

  globalThis.VodCtrlFTwitch = Object.freeze({
    extractVodIdFromUrl,
    formatTimestamp,
    formatCompactSpan,
    buildVodUrl,
    findVodChatHeader,
    seekVodPlayer
  });
})();
