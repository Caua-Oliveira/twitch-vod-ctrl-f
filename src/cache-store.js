/**
 * IndexedDB cache for indexed Twitch VOD chat logs.
 *
 * Keeps recently indexed VODs locally in the browser so follow-up searches and
 * incremental Full Chat upgrades reuse already-downloaded messages, and supports
 * automatic daily expiration cleanup.
 */

import { CACHE_CONFIG } from "./constants.js";

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(CACHE_CONFIG.DB_NAME, CACHE_CONFIG.DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(CACHE_CONFIG.STORE_NAME)) {
        const store = db.createObjectStore(CACHE_CONFIG.STORE_NAME, {
          keyPath: "videoId"
        });
        store.createIndex("lastAccessedAt", "lastAccessedAt", { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Failed to open cache database."));
  });
}

function runTransaction(db, mode, operation) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CACHE_CONFIG.STORE_NAME, mode);
    const store = tx.objectStore(CACHE_CONFIG.STORE_NAME);
    const result = operation(store);

    tx.oncomplete = () => resolve(result?.result ?? result);
    tx.onerror = () => reject(tx.error || new Error("Cache transaction failed."));
    tx.onabort = () => reject(tx.error || new Error("Cache transaction aborted."));
  });
}

/**
 * Deletes any cached VODs whose `indexedAt` timestamp is older than `maxAgeMs`.
 * Returns the number of expired entries removed.
 */
export async function pruneExpiredVods(maxAgeMs) {
  const limitMs = Number(maxAgeMs) || 0;
  if (limitMs <= 0) {
    return 0;
  }

  const db = await openDatabase();
  try {
    const allEntries = await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_CONFIG.STORE_NAME, "readonly");
      const req = tx.objectStore(CACHE_CONFIG.STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });

    const cutoff = Date.now() - limitMs;
    const expired = allEntries.filter((entry) => {
      const stamp = entry.indexedAt || entry.lastAccessedAt || 0;
      return stamp > 0 && stamp < cutoff;
    });

    if (expired.length > 0) {
      await runTransaction(db, "readwrite", (store) => {
        for (const item of expired) {
          store.delete(item.videoId);
        }
      });
    }

    return expired.length;
  } finally {
    db.close();
  }
}

/**
 * Retrieves a cached VOD entry by videoId and refreshes its LRU timestamp.
 * If `maxAgeMs > 0` and the entry is expired, deletes it and returns null.
 */
export async function getCachedVod(videoId, { maxAgeMs = 0 } = {}) {
  const db = await openDatabase();
  try {
    const entry = await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_CONFIG.STORE_NAME, "readonly");
      const req = tx.objectStore(CACHE_CONFIG.STORE_NAME).get(String(videoId));
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });

    if (!entry) {
      return null;
    }

    if (maxAgeMs > 0) {
      const stamp = entry.indexedAt || entry.lastAccessedAt || 0;
      if (stamp > 0 && Date.now() - stamp >= maxAgeMs) {
        await runTransaction(db, "readwrite", (store) => store.delete(String(videoId)));
        return null;
      }
    }

    entry.lastAccessedAt = Date.now();
    await runTransaction(db, "readwrite", (store) => store.put(entry));
    return entry;
  } finally {
    db.close();
  }
}

/**
 * Saves an indexed VOD chat entry and evicts the oldest entries beyond MAX_CACHED_VODS.
 */
export async function saveCachedVod(entry) {
  const db = await openDatabase();
  try {
    const now = Date.now();
    const record = {
      ...entry,
      videoId: String(entry.videoId),
      gaps: Array.isArray(entry.gaps) ? entry.gaps : [],
      indexedAt: entry.indexedAt || now,
      lastAccessedAt: now
    };

    await runTransaction(db, "readwrite", (store) => store.put(record));

    // Prune least-recently-used entries if over capacity
    const allEntries = await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_CONFIG.STORE_NAME, "readonly");
      const req = tx.objectStore(CACHE_CONFIG.STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });

    if (allEntries.length > CACHE_CONFIG.MAX_CACHED_VODS) {
      const stale = allEntries
        .sort((a, b) => (a.lastAccessedAt || 0) - (b.lastAccessedAt || 0))
        .slice(0, allEntries.length - CACHE_CONFIG.MAX_CACHED_VODS);

      await runTransaction(db, "readwrite", (store) => {
        for (const item of stale) {
          store.delete(item.videoId);
        }
      });
    }

    return record;
  } finally {
    db.close();
  }
}

/**
 * Lists lightweight summaries of all cached VODs (newest first), excluding raw message arrays.
 */
export async function listCachedVods() {
  const db = await openDatabase();
  try {
    const allEntries = await new Promise((resolve, reject) => {
      const tx = db.transaction(CACHE_CONFIG.STORE_NAME, "readonly");
      const req = tx.objectStore(CACHE_CONFIG.STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });

    return allEntries
      .map((item) => ({
        videoId: item.videoId,
        title: item.metadata?.title || "Untitled VOD",
        channelName: item.metadata?.channelName || "Unknown",
        lengthSeconds: item.metadata?.lengthSeconds || 0,
        messageCount: Array.isArray(item.messages) ? item.messages.length : 0,
        scanMode: item.scanMode || "smart",
        gapCount: Array.isArray(item.gaps) ? item.gaps.length : 0,
        indexedAt: item.indexedAt || 0,
        lastAccessedAt: item.lastAccessedAt || 0
      }))
      .sort((a, b) => b.lastAccessedAt - a.lastAccessedAt);
  } finally {
    db.close();
  }
}

/**
 * Deletes a single cached VOD entry by videoId.
 */
export async function deleteCachedVod(videoId) {
  const db = await openDatabase();
  try {
    await runTransaction(db, "readwrite", (store) => store.delete(String(videoId)));
  } finally {
    db.close();
  }
}

/**
 * Clears all cached VOD chat logs from IndexedDB.
 */
export async function clearVodCache() {
  const db = await openDatabase();
  try {
    await runTransaction(db, "readwrite", (store) => store.clear());
  } finally {
    db.close();
  }
}
