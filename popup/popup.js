/**
 * Settings & cache management logic for the extension toolbar popup.
 */

import { DEFAULT_SETTINGS } from "../src/constants.js";
import { formatDurationCompact } from "../src/time-utils.js";

const form = document.getElementById("settings-form");
const scanModeSelect = document.getElementById("scan-mode");
const leadInInput = document.getElementById("lead-in");
const cacheExpirySelect = document.getElementById("cache-expiry");
const saveStatus = document.getElementById("save-status");
const cacheCount = document.getElementById("cache-count");
const cacheList = document.getElementById("cache-list");
const clearCacheBtn = document.getElementById("clear-cache");
const permBanner = document.getElementById("perm-banner");
const grantPermsBtn = document.getElementById("grant-perms-btn");

const REQUIRED_ORIGINS = [
  "https://www.twitch.tv/*",
  "https://gql.twitch.tv/*"
];

async function checkHostPermissions() {
  try {
    if (globalThis.browser?.permissions?.contains) {
      return Boolean(
        await globalThis.browser.permissions.contains({ origins: REQUIRED_ORIGINS })
      );
    }
    if (chrome?.permissions?.contains) {
      return await new Promise((resolve) => {
        chrome.permissions.contains({ origins: REQUIRED_ORIGINS }, (granted) => {
          resolve(Boolean(granted));
        });
      });
    }
  } catch {
    return true;
  }
  return true;
}

async function requestHostPermissions() {
  try {
    if (globalThis.browser?.permissions?.request) {
      return Boolean(
        await globalThis.browser.permissions.request({ origins: REQUIRED_ORIGINS })
      );
    }
    if (chrome?.permissions?.request) {
      return await new Promise((resolve) => {
        chrome.permissions.request({ origins: REQUIRED_ORIGINS }, (granted) => {
          resolve(Boolean(granted));
        });
      });
    }
  } catch {
    return false;
  }
  return true;
}

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response?.ok) {
        reject(new Error(response?.error || "Request failed."));
        return;
      }
      resolve(response);
    });
  });
}

function renderCache(items) {
  cacheCount.textContent = String(items.length);
  cacheList.innerHTML = "";

  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No VODs cached yet. Open any Twitch VOD to search.";
    cacheList.appendChild(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement("div");
    row.className = "cache-item";

    const meta = document.createElement("div");
    meta.className = "cache-meta";

    const title = document.createElement("div");
    title.className = "cache-title";
    title.textContent = `${item.channelName} — ${item.title}`;
    title.title = title.textContent;

    const sub = document.createElement("div");
    sub.className = "cache-sub";
    const modeLabel = item.scanMode === "full" ? "Full chat" : "Smart scan";
    sub.textContent = `${item.messageCount.toLocaleString()} msgs · ${formatDurationCompact(
      item.lengthSeconds
    )} · ${modeLabel}`;

    meta.appendChild(title);
    meta.appendChild(sub);

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "cache-del";
    delBtn.textContent = "Remove";
    delBtn.addEventListener("click", async () => {
      try {
        const res = await sendMessage({
          type: "DELETE_CACHE_ITEM",
          videoId: item.videoId
        });
        renderCache(res.items || []);
      } catch (err) {
        showSaveStatus(err.message, true);
      }
    });

    row.appendChild(meta);
    row.appendChild(delBtn);
    cacheList.appendChild(row);
  }
}

function showSaveStatus(text, isError = false) {
  saveStatus.textContent = text;
  saveStatus.className = isError ? "save-status error" : "save-status";
  if (text && !isError) {
    setTimeout(() => {
      if (saveStatus.textContent === text) {
        saveStatus.textContent = "";
      }
    }, 2500);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await sendMessage({
      type: "SAVE_SETTINGS",
      payload: {
        scanMode: scanModeSelect.value,
        leadInSeconds: Number(leadInInput.value),
        cacheExpiryHours: Number(cacheExpirySelect.value)
      }
    });
    const cacheRes = await sendMessage({ type: "LIST_CACHE" });
    renderCache(cacheRes.items || []);
    showSaveStatus("Saved!");
  } catch (err) {
    showSaveStatus(err.message, true);
  }
});

clearCacheBtn.addEventListener("click", async () => {
  try {
    await sendMessage({ type: "CLEAR_CACHE" });
    renderCache([]);
  } catch (err) {
    showSaveStatus(err.message, true);
  }
});

grantPermsBtn.addEventListener("click", async () => {
  const granted = await requestHostPermissions();
  if (granted) {
    permBanner.hidden = true;
    showSaveStatus("Permissions granted! Refresh any open Twitch VOD tab.");
  } else {
    showSaveStatus("Permissions were not granted.", true);
  }
});

async function init() {
  try {
    const [hasPerms, settingsRes, cacheRes] = await Promise.all([
      checkHostPermissions(),
      sendMessage({ type: "GET_SETTINGS" }),
      sendMessage({ type: "LIST_CACHE" })
    ]);
    permBanner.hidden = hasPerms;
    const s = settingsRes.settings || DEFAULT_SETTINGS;
    scanModeSelect.value = s.scanMode || "smart";
    leadInInput.value = String(s.leadInSeconds ?? 15);
    cacheExpirySelect.value = String(s.cacheExpiryHours ?? 24);
    renderCache(cacheRes.items || []);
  } catch (err) {
    showSaveStatus(err.message, true);
  }
}

init();
