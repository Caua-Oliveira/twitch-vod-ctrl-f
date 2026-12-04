/**
 * Local Twitch VOD chat search engine:
 * - Keyword & mention search (OR aliases, exact phrases, whole-word matching,
 *   30s burst collapsing to the longest context-rich message, timeline heatmap).
 * - User message search (matches display name or login, strips leading @,
 *   never applies 30s dedupe, chronological order, timeline heatmap).
 */

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Parses a keyword search query into OR-branches of AND-terms.
 * Supports:
 * - Single terms / streamer names: `shroud`
 * - Multi-word AND queries: `kai cenat`
 * - Exact quoted phrases: `"game awards"`
 * - OR aliases via `|` or uppercase `OR`: `caedrel | pedro`
 */
function parseKeywordQuery(rawQuery) {
  const trimmed = String(rawQuery || "").trim();
  if (!trimmed) {
    return { branches: [], highlightTerms: [] };
  }

  const branchStrings = trimmed
    .split(/\s*\|\s*|\s+OR\s+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const branches = [];
  const highlightSet = new Set();

  for (const branchStr of branchStrings) {
    const terms = [];
    const tokenPattern = /"([^"]+)"|(\S+)/g;
    let match;
    while ((match = tokenPattern.exec(branchStr)) !== null) {
      const term = (match[1] ?? match[2] ?? "").trim().toLowerCase();
      if (term) {
        terms.push(term);
        highlightSet.add(term);
      }
    }
    if (terms.length > 0) {
      branches.push(terms);
    }
  }

  return {
    branches,
    highlightTerms: Array.from(highlightSet)
  };
}

/**
 * Builds a matcher function for a single keyword term, honoring whole-word mode.
 */
function createTermMatcher(term, wholeWord) {
  if (!wholeWord) {
    return (lowerText) => lowerText.includes(term);
  }
  const escaped = escapeRegExp(term);
  const regex = new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, "i");
  return (lowerText) => regex.test(lowerText);
}

/**
 * Builds evenly spaced VOD timeline heatmap bins showing where matches occur.
 */
function buildTimelineBuckets(hits, totalDurationSeconds, bucketCount = 48) {
  if (!Array.isArray(hits) || hits.length === 0) {
    return [];
  }

  const maxHitOffset = hits[hits.length - 1]?.offset || 0;
  const duration = Math.max(Math.floor(Number(totalDurationSeconds) || 0), maxHitOffset + 1, 1);
  const bins = Math.min(bucketCount, Math.max(1, duration));
  const binWidth = duration / bins;

  const buckets = Array.from({ length: bins }, (_, idx) => ({
    startSeconds: Math.floor(idx * binWidth),
    endSeconds: Math.min(duration, Math.ceil((idx + 1) * binWidth)),
    count: 0,
    firstHitOffset: null
  }));

  for (const hit of hits) {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor(hit.offset / binWidth)));
    buckets[idx].count += 1;
    if (buckets[idx].firstHitOffset === null) {
      buckets[idx].firstHitOffset = hit.offset;
    }
  }

  return buckets;
}

/**
 * Measures how much unique textual context a message carries so repeated-word spam
 * (e.g. "kai cenat kai cenat kai cenat") does not outrank a genuine explanatory sentence.
 */
function computeContextScore(message) {
  const base =
    typeof message?.plainText === "string" && message.plainText.length > 0
      ? message.plainText
      : String(message?.text || "");

  const tokens = base
    .replace(/https?:\/\/\S+/gi, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) {
    return String(message?.text || "").trim().length;
  }

  const seen = new Set();
  let uniqueChars = 0;
  for (const token of tokens) {
    const key = token.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    uniqueChars += key.length + 1;
  }

  return uniqueChars;
}

/**
 * Collapses matching messages sent within `windowSeconds` of each burst's first message
 * into a single representative entry—choosing the message with the richest/longest context
 * while keeping the burst's start timestamp and total `burstCount`.
 */
export function collapseMessageBursts(messages, windowSeconds = 30) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return [];
  }

  const windowSec = Math.max(0, Math.floor(Number(windowSeconds) || 0));
  if (windowSec === 0) {
    return messages.map((m) => ({
      offset: m.offset,
      messageOffset: m.offset,
      author: m.author,
      authorLogin: m.authorLogin || String(m.author || "").toLowerCase(),
      text: m.text,
      burstCount: 1
    }));
  }

  const result = [];
  let burstStart = messages[0].offset;
  let burstBest = messages[0];
  let burstBestScore = computeContextScore(messages[0]);
  let burstCount = 1;

  const flushBurst = () => {
    result.push({
      offset: burstStart,
      messageOffset: burstBest.offset,
      author: burstBest.author,
      authorLogin: burstBest.authorLogin || String(burstBest.author || "").toLowerCase(),
      text: burstBest.text,
      burstCount
    });
  };

  for (let i = 1; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.offset - burstStart <= windowSec) {
      burstCount += 1;
      const score = computeContextScore(msg);
      if (
        score > burstBestScore ||
        (score === burstBestScore && String(msg.text || "").length > String(burstBest.text || "").length)
      ) {
        burstBest = msg;
        burstBestScore = score;
      }
    } else {
      flushBurst();
      burstStart = msg.offset;
      burstBest = msg;
      burstBestScore = computeContextScore(msg);
      burstCount = 1;
    }
  }

  flushBurst();
  return result;
}

/**
 * Local keyword/mention search over all indexed chat messages.
 * Returns clustered conversation moments, an individual chronological message list,
 * and a clickable timeline heatmap.
 */
export function searchMessagesByKeyword(
  messages,
  query,
  {
    clusterGapSeconds = 60,
    collapseWindowSeconds = 30,
    maxResults = 50,
    maxClusterMessages = 60,
    maxIndividualMessages = 300,
    wholeWord = false,
    sortBy = "mentions", // "mentions" | "time"
    lengthSeconds = 0
  } = {}
) {
  const trimmed = String(query || "").trim();
  if (!trimmed || !Array.isArray(messages) || messages.length === 0) {
    return {
      overview: "",
      totalHits: 0,
      displayedHits: 0,
      collapseWindowSeconds,
      terms: [],
      timelineBuckets: [],
      matches: [],
      individualMessages: []
    };
  }

  const { branches, highlightTerms } = parseKeywordQuery(trimmed);
  if (branches.length === 0) {
    return {
      overview: "",
      totalHits: 0,
      displayedHits: 0,
      collapseWindowSeconds,
      terms: [],
      timelineBuckets: [],
      matches: [],
      individualMessages: []
    };
  }

  const compiledBranches = branches.map((terms) =>
    terms.map((term) => createTermMatcher(term, wholeWord))
  );

  const hits = [];
  for (const msg of messages) {
    const lower = String(msg.text || "").toLowerCase();
    const matched = compiledBranches.some((matchers) =>
      matchers.every((check) => check(lower))
    );
    if (matched) {
      hits.push(msg);
    }
  }

  if (hits.length === 0) {
    return {
      overview: `No chat messages matched "${trimmed}"${wholeWord ? " (whole word)" : ""}. Try unchecking Whole word or loading Full Chat.`,
      totalHits: 0,
      displayedHits: 0,
      collapseWindowSeconds,
      terms: highlightTerms,
      timelineBuckets: [],
      matches: [],
      individualMessages: []
    };
  }

  // Group hits separated by <= clusterGapSeconds into contiguous conversation moments
  const clusters = [];
  let current = {
    startSeconds: hits[0].offset,
    endSeconds: hits[0].offset,
    messages: [hits[0]]
  };

  for (let i = 1; i < hits.length; i++) {
    const msg = hits[i];
    if (msg.offset - current.endSeconds <= clusterGapSeconds) {
      current.endSeconds = msg.offset;
      current.messages.push(msg);
    } else {
      clusters.push(current);
      current = {
        startSeconds: msg.offset,
        endSeconds: msg.offset,
        messages: [msg]
      };
    }
  }
  clusters.push(current);

  const sortedClusters = [...clusters]
    .sort((a, b) =>
      sortBy === "time"
        ? a.startSeconds - b.startSeconds
        : b.messages.length - a.messages.length || a.startSeconds - b.startSeconds
    )
    .slice(0, maxResults);

  const matches = sortedClusters.map((cluster) => {
    const count = cluster.messages.length;
    const confidence = count >= 5 ? "high" : count >= 2 ? "medium" : "low";
    const collapsedClusterMessages = collapseMessageBursts(
      cluster.messages,
      collapseWindowSeconds
    ).slice(0, maxClusterMessages);

    return {
      startSeconds: cluster.startSeconds,
      endSeconds: Math.max(cluster.endSeconds, cluster.startSeconds + 15),
      confidence,
      messageCount: count,
      title: `${count} ${count === 1 ? "mention" : "mentions"} of "${trimmed}"`,
      reason:
        count >= 5
          ? "Active chat spike discussing this keyword."
          : count >= 2
            ? "Multiple viewers mentioned this around this timestamp."
            : "Single chat mention at this timestamp.",
      messages: collapsedClusterMessages
    };
  });

  const collapsedAll = collapseMessageBursts(hits, collapseWindowSeconds);
  const individualMessages = collapsedAll.slice(0, maxIndividualMessages);
  const timelineBuckets = buildTimelineBuckets(hits, lengthSeconds);

  const collapseNote =
    collapseWindowSeconds > 0 && collapsedAll.length < hits.length
      ? ` (collapsed to ${collapsedAll.length.toLocaleString()} in ${collapseWindowSeconds}s bursts)`
      : "";

  return {
    overview: `Found ${hits.length.toLocaleString()} ${
      hits.length === 1 ? "message" : "messages"
    }${collapseNote} across ${clusters.length.toLocaleString()} ${
      clusters.length === 1 ? "moment" : "moments"
    }.`,
    totalHits: hits.length,
    displayedHits: collapsedAll.length,
    collapseWindowSeconds,
    terms: highlightTerms,
    timelineBuckets,
    matches,
    individualMessages
  };
}

/**
 * Parses one or more Twitch usernames from input (supports leading @ and | or , separators).
 */
function parseUsernames(rawQuery) {
  return String(rawQuery || "")
    .split(/\s*(?:\||,|\s+OR\s+)\s*/)
    .map((name) => name.trim().replace(/^@+/, "").toLowerCase())
    .filter(Boolean);
}

/**
 * Finds all chat messages sent by one or more Twitch users in chronological order.
 * Never applies 30s burst deduplication so every message sent by the user is preserved.
 */
export function searchMessagesByUser(
  messages,
  query,
  {
    exactMatch = true,
    maxResults = 500,
    lengthSeconds = 0
  } = {}
) {
  const targets = parseUsernames(query);
  const displayQuery = String(query || "").trim();

  if (targets.length === 0 || !Array.isArray(messages) || messages.length === 0) {
    return {
      overview: "",
      totalHits: 0,
      displayedHits: 0,
      matchedAuthors: [],
      timelineBuckets: [],
      individualMessages: []
    };
  }

  const hits = [];
  const matchedAuthorsSet = new Set();

  for (const msg of messages) {
    const authorLower = String(msg.author || "").toLowerCase();
    const loginLower = String(msg.authorLogin || authorLower).toLowerCase();

    const matched = exactMatch
      ? targets.some((t) => authorLower === t || loginLower === t)
      : targets.some((t) => authorLower.includes(t) || loginLower.includes(t));

    if (matched) {
      hits.push(msg);
      if (msg.author) {
        matchedAuthorsSet.add(msg.author);
      }
    }
  }

  if (hits.length === 0) {
    // Check if partial username matches exist so we can guide the user if exactMatch was on
    let suggestion = "";
    if (exactMatch) {
      const partialMatches = new Set();
      for (const msg of messages) {
        const authorLower = String(msg.author || "").toLowerCase();
        const loginLower = String(msg.authorLogin || authorLower).toLowerCase();
        if (targets.some((t) => authorLower.includes(t) || loginLower.includes(t))) {
          partialMatches.add(msg.author);
          if (partialMatches.size >= 3) break;
        }
      }
      if (partialMatches.size > 0) {
        suggestion = ` Partial matches found (${Array.from(partialMatches).join(", ")}) — uncheck "Exact username" to include them.`;
      }
    }

    return {
      overview: `No messages found from "${displayQuery}".${suggestion || " Try loading Full Chat if they only chatted briefly."}`,
      totalHits: 0,
      displayedHits: 0,
      matchedAuthors: [],
      timelineBuckets: [],
      individualMessages: []
    };
  }

  const individualMessages = hits.slice(0, maxResults).map((m) => ({
    offset: m.offset,
    messageOffset: m.offset,
    author: m.author,
    authorLogin: m.authorLogin || String(m.author || "").toLowerCase(),
    text: m.text,
    burstCount: 1
  }));

  const matchedAuthors = Array.from(matchedAuthorsSet);
  const authorLabel =
    matchedAuthors.length === 1
      ? matchedAuthors[0]
      : `${matchedAuthors.length} users`;

  return {
    overview: `Found ${hits.length.toLocaleString()} ${
      hits.length === 1 ? "message" : "messages"
    } sent by ${authorLabel}.`,
    totalHits: hits.length,
    displayedHits: hits.length,
    matchedAuthors,
    timelineBuckets: buildTimelineBuckets(hits, lengthSeconds),
    individualMessages
  };
}
