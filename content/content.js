/**
 * Main content script for VOD Ctrl+F.
 *
 * Watches Twitch SPA navigation onto `/videos/<id>` pages, docks a compact trigger
 * button inside the VOD chat header, manages the Shadow DOM search drawer for
 * Keyword and User chat searches, and communicates with the background worker.
 */

(() => {
  const { BUTTON_CSS, DRAWER_CSS } = globalThis.VodCtrlFStyles;
  const {
    extractVodIdFromUrl,
    formatTimestamp,
    formatCompactSpan,
    buildVodUrl,
    findVodChatHeader,
    seekVodPlayer
  } = globalThis.VodCtrlFTwitch;

  const BUTTON_HOST_ID = "vod-ctrl-f-button-host";
  const DRAWER_HOST_ID = "vod-ctrl-f-drawer-host";
  const PORT_NAME = "vod-ctrl-f-port";

  const state = {
    videoId: null,
    isOpen: false,
    searchType: "keyword", // "keyword" | "user"
    keywordWholeWord: false,
    keywordCollapseBursts: true,
    keywordViewMode: "moments", // "moments" | "messages"
    keywordSortBy: "mentions", // "mentions" | "time"
    userExactMatch: true,
    isBusy: false,
    activeRequestId: null,
    cachedSummary: null,
    settings: {
      scanMode: "smart",
      leadInSeconds: 15,
      cacheExpiryHours: 24
    },
    lastResult: null,
    port: null
  };

  let buttonHostEl = null;
  let drawerHostEl = null;
  let ui = null;
  let toastTimer = null;
  let requestCounter = 0;

  function nextRequestId() {
    requestCounter += 1;
    return `req-${Date.now()}-${requestCounter}`;
  }

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * Safely appends chat text while highlighting matched terms using <mark> elements
   * (never uses innerHTML on untrusted chat content).
   */
  function appendHighlightedText(container, text, terms) {
    const str = String(text || "");
    const cleanTerms = Array.isArray(terms)
      ? terms
          .filter((t) => typeof t === "string" && t.length > 0)
          .sort((a, b) => b.length - a.length)
      : [];

    if (cleanTerms.length === 0) {
      container.append(str);
      return;
    }

    const pattern = new RegExp(`(${cleanTerms.map(escapeRegExp).join("|")})`, "gi");
    let lastIdx = 0;
    let match;

    while ((match = pattern.exec(str)) !== null) {
      if (match.index > lastIdx) {
        container.append(str.slice(lastIdx, match.index));
      }
      const mark = document.createElement("mark");
      mark.className = "match-hl";
      mark.textContent = match[0];
      container.appendChild(mark);
      lastIdx = pattern.lastIndex;
      if (match[0].length === 0) {
        pattern.lastIndex += 1;
      }
    }

    if (lastIdx < str.length) {
      container.append(str.slice(lastIdx));
    }
  }

  /**
   * Prevents Twitch's global player hotkeys (space, f, m, k, j, l, arrows) from firing
   * while typing inside the search input.
   */
  function shieldFromTwitchHotkeys(inputEl) {
    for (const eventName of ["keydown", "keyup", "keypress"]) {
      inputEl.addEventListener(eventName, (event) => {
        if (event.key === "Escape") {
          setDrawerOpen(false);
          return;
        }
        event.stopPropagation();
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Background Worker Port Messaging
  // ---------------------------------------------------------------------------

  function ensurePort() {
    if (state.port) return state.port;

    const port = chrome.runtime.connect({ name: PORT_NAME });
    state.port = port;
    port.onMessage.addListener(handleWorkerMessage);
    port.onDisconnect.addListener(() => {
      if (state.port === port) {
        state.port = null;
      }
      if (state.isBusy) {
        setBusy(false);
        showError("Connection to extension background worker was interrupted. Try again.");
      }
    });
    return port;
  }

  function postToWorker(message) {
    try {
      ensurePort().postMessage(message);
    } catch (err) {
      state.port = null;
      setBusy(false);
      showError(err?.message || "Extension was reloaded. Refresh this Twitch page to reconnect.");
    }
  }

  function requestVodStatus() {
    if (!state.videoId) return;
    postToWorker({
      type: "GET_VOD_STATUS",
      requestId: nextRequestId(),
      videoId: state.videoId
    });
  }

  function handleWorkerMessage(msg) {
    if (!msg) return;
    if (
      msg.requestId &&
      state.activeRequestId &&
      msg.type !== "VOD_STATUS" &&
      msg.requestId !== state.activeRequestId
    ) {
      return;
    }

    switch (msg.type) {
      case "VOD_STATUS": {
        if (msg.videoId !== state.videoId) return;
        state.cachedSummary = msg.cached || null;
        if (msg.settings) {
          state.settings = { ...state.settings, ...msg.settings };
        }
        renderStatusHeader();
        break;
      }

      case "PROGRESS":
        showProgress(msg.percent ?? 0, msg.statusText || "Working...");
        break;

      case "VOD_INDEXED":
        state.cachedSummary = msg.cached || null;
        renderStatusHeader();
        break;

      case "INDEX_COMPLETE": {
        state.cachedSummary = msg.cached || null;
        state.activeRequestId = null;
        setBusy(false);
        hideProgress();
        renderStatusHeader();
        const reuseNote = msg.reusedSmartScan ? " (filled skipped gaps)" : "";
        showToast(
          `Indexed ${state.cachedSummary?.messageCount?.toLocaleString() || 0} chat messages${reuseNote}!`
        );
        if (ui?.searchInput?.value?.trim()) {
          runSearch();
        }
        break;
      }

      case "SEARCH_RESULT":
        state.cachedSummary = msg.cached || state.cachedSummary;
        state.lastResult = msg;
        state.activeRequestId = null;
        setBusy(false);
        hideProgress();
        hideError();
        renderStatusHeader();
        renderResults(msg);
        break;

      case "CANCELLED":
        state.activeRequestId = null;
        setBusy(false);
        hideProgress();
        showToast("Cancelled.");
        break;

      case "ERROR":
        state.activeRequestId = null;
        setBusy(false);
        hideProgress();
        showError(msg.error || "An unknown error occurred.");
        break;
    }
  }

  // ---------------------------------------------------------------------------
  // Actions & State Helpers
  // ---------------------------------------------------------------------------

  function setBusy(busy) {
    state.isBusy = busy;
    if (!ui) return;
    ui.searchBtn.disabled = busy;
    ui.searchInput.disabled = busy;
    ui.reindexBtn.disabled = busy;
    ui.cancelBtn.hidden = !busy;
  }

  function showProgress(percent, text) {
    if (!ui) return;
    hideError();
    ui.progressWrap.hidden = false;
    ui.progressFill.style.width = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
    ui.progressText.textContent = text;
  }

  function hideProgress() {
    if (!ui) return;
    ui.progressWrap.hidden = true;
    ui.progressFill.style.width = "0%";
  }

  function showError(text) {
    if (!ui) return;
    ui.errorBox.textContent = text;
    ui.errorBox.hidden = false;
  }

  function hideError() {
    if (!ui) return;
    ui.errorBox.hidden = true;
    ui.errorBox.textContent = "";
  }

  function showToast(text, isError = false) {
    if (!ui) return;
    ui.toast.textContent = text;
    ui.toast.classList.toggle("error", isError);
    ui.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (ui) ui.toast.hidden = true;
    }, 2800);
  }

  function jumpWithLeadIn(seconds, leadIn) {
    const target = Math.max(0, Math.floor(seconds) - leadIn);
    const result = seekVodPlayer(target);
    if (result.ok) {
      const leadNote = leadIn > 0 ? ` (-${leadIn}s lead-in)` : "";
      showToast(`Jumped to ${formatTimestamp(result.targetSeconds)}${leadNote}`);
    } else {
      showToast(result.error, true);
    }
  }

  function setSearchType(type) {
    state.searchType = type === "user" ? "user" : "keyword";
    if (!ui) return;
    ui.tabKeyword.classList.toggle("active", state.searchType === "keyword");
    ui.tabUser.classList.toggle("active", state.searchType === "user");
    ui.keywordOptions.hidden = state.searchType !== "keyword";
    ui.userOptions.hidden = state.searchType !== "user";
    ui.searchInput.setAttribute(
      "aria-label",
      state.searchType === "user" ? "Search by username" : "Search by keyword"
    );
  }

  function updateOptionControls() {
    if (!ui) return;
    ui.wholeWordCheckbox.checked = state.keywordWholeWord;
    ui.collapseBurstsCheckbox.checked = state.keywordCollapseBursts;
    ui.viewMomentsBtn.classList.toggle("active", state.keywordViewMode === "moments");
    ui.viewMessagesBtn.classList.toggle("active", state.keywordViewMode === "messages");
    ui.sortWrap.hidden = state.keywordViewMode !== "moments";
    ui.sortMentionsBtn.classList.toggle("active", state.keywordSortBy === "mentions");
    ui.sortTimeBtn.classList.toggle("active", state.keywordSortBy === "time");
    ui.exactUserCheckbox.checked = state.userExactMatch;
  }

  function rerunIfCached() {
    if (state.cachedSummary && ui?.searchInput?.value?.trim() && !state.isBusy) {
      runSearch();
    }
  }

  function runSearch({ forceReindex = false, scanModeOverride = null } = {}) {
    if (!state.videoId || state.isBusy) return;
    const query = ui.searchInput.value.trim();
    if (!query) {
      showError(
        state.searchType === "user"
          ? "Type a Twitch username to see their messages."
          : "Type a keyword or name to search this VOD."
      );
      ui.searchInput.focus();
      return;
    }

    hideError();
    const requestId = nextRequestId();
    state.activeRequestId = requestId;
    setBusy(true);
    showProgress(3, "Starting search...");

    postToWorker({
      type: "INDEX_AND_SEARCH",
      requestId,
      videoId: state.videoId,
      query,
      searchType: state.searchType,
      wholeWord: state.keywordWholeWord,
      sortBy: state.keywordSortBy,
      collapseWindowSeconds: state.keywordCollapseBursts ? 30 : 0,
      exactUsername: state.userExactMatch,
      forceReindex,
      scanMode: scanModeOverride || state.settings.scanMode
    });
  }

  function runIndexUpgrade() {
    if (!state.videoId || state.isBusy) return;
    const targetMode =
      state.cachedSummary?.scanMode === "smart" ? "full" : state.settings.scanMode;

    hideError();
    const requestId = nextRequestId();
    state.activeRequestId = requestId;
    setBusy(true);
    showProgress(
      3,
      targetMode === "full" ? "Filling skipped gaps for Full Chat..." : "Re-indexing VOD..."
    );

    postToWorker({
      type: "INDEX_ONLY",
      requestId,
      videoId: state.videoId,
      forceReindex: true,
      scanMode: targetMode
    });
  }

  function cancelActiveRequest() {
    if (!state.isBusy) return;
    postToWorker({ type: "CANCEL", requestId: state.activeRequestId });
  }

  function searchUserFromClick(username) {
    if (!ui || !username || state.isBusy) return;
    setSearchType("user");
    ui.searchInput.value = username;
    runSearch();
  }

  function setDrawerOpen(open) {
    state.isOpen = open;
    if (!ui) return;
    ui.drawer.hidden = !open;
    ui.triggerBtn.classList.toggle("open", open);
    if (open) {
      requestVodStatus();
      setTimeout(() => ui?.searchInput?.focus(), 20);
    }
  }

  // ---------------------------------------------------------------------------
  // Button Placement & Result Renderers
  // ---------------------------------------------------------------------------

  function syncButtonPlacement() {
    if (!buttonHostEl || !ui) return;

    const header = findVodChatHeader();
    if (header) {
      if (window.getComputedStyle(header).position === "static") {
        header.style.position = "relative";
      }
      if (buttonHostEl.parentElement !== header) {
        buttonHostEl.style.cssText =
          "position:absolute;right:8px;top:50%;transform:translateY(-50%);z-index:10;display:inline-flex;align-items:center;";
        header.appendChild(buttonHostEl);
      }
      ui.triggerBtn.classList.remove("floating-fallback");
      return;
    }

    if (buttonHostEl.parentElement !== document.documentElement) {
      buttonHostEl.style.cssText = "";
      document.documentElement.appendChild(buttonHostEl);
    }
    ui.triggerBtn.classList.add("floating-fallback");
  }

  function renderStatusHeader() {
    if (!ui) return;
    const summary = state.cachedSummary;
    if (summary) {
      const modeText = summary.scanMode === "full" ? "Full chat" : "Smart scan";
      ui.cacheBadge.textContent = `Indexed · ${summary.messageCount.toLocaleString()} msgs (${modeText})`;
      ui.cacheBadge.classList.add("ready");
      ui.reindexBtn.hidden = false;
      ui.reindexBtn.textContent = summary.scanMode === "smart" ? "Load Full Chat" : "Re-index";
      ui.reindexBtn.title =
        summary.scanMode === "smart"
          ? "Fill only the gaps skipped by Smart Scan to get 100% of chat"
          : "Re-download chat replay for this VOD";
    } else {
      const defaultMode = state.settings.scanMode === "full" ? "Full chat" : "Smart scan";
      ui.cacheBadge.textContent = `Not indexed yet (${defaultMode} on first search)`;
      ui.cacheBadge.classList.remove("ready");
      ui.reindexBtn.hidden = true;
    }
  }

  function renderTimelineHeatmap(buckets, leadIn, isUserSearch) {
    if (!Array.isArray(buckets) || buckets.length === 0) return null;

    const maxCount = Math.max(...buckets.map((b) => b.count || 0), 1);
    const wrap = document.createElement("div");
    wrap.className = "heatmap-wrap";

    const header = document.createElement("div");
    header.className = "heatmap-header";
    const label = document.createElement("span");
    label.textContent = isUserSearch
      ? "User messages across VOD timeline"
      : "Mentions across VOD timeline";
    const hint = document.createElement("span");
    hint.className = "heatmap-hint";
    hint.textContent = "Click a spike to jump";
    header.append(label, hint);

    const bars = document.createElement("div");
    bars.className = "heatmap-bars";
    const unitSingular = isUserSearch ? "message" : "mention";
    const unitPlural = isUserSearch ? "messages" : "mentions";

    for (const bucket of buckets) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = bucket.count > 0 ? "heatmap-bar active" : "heatmap-bar";
      btn.style.height = `${
        bucket.count > 0 ? Math.max(18, Math.round((bucket.count / maxCount) * 100)) : 8
      }%`;

      const rangeLabel = `${formatTimestamp(bucket.startSeconds)} – ${formatTimestamp(
        bucket.endSeconds
      )}`;
      btn.title =
        bucket.count > 0
          ? `${rangeLabel} · ${bucket.count} ${bucket.count === 1 ? unitSingular : unitPlural} (click to jump)`
          : `${rangeLabel} · 0 ${unitPlural}`;

      if (bucket.count > 0) {
        btn.addEventListener("click", () => {
          jumpWithLeadIn(bucket.firstHitOffset ?? bucket.startSeconds, leadIn);
        });
      } else {
        btn.disabled = true;
      }
      bars.appendChild(btn);
    }

    const axis = document.createElement("div");
    axis.className = "heatmap-axis";
    const startTick = document.createElement("span");
    startTick.textContent = "00:00:00";
    const endTick = document.createElement("span");
    endTick.textContent = formatTimestamp(buckets[buckets.length - 1].endSeconds);
    axis.append(startTick, endTick);

    wrap.append(header, bars, axis);
    return wrap;
  }

  function createMessageRow(msg, terms, leadIn, { showBurstBadge = true } = {}) {
    const row = document.createElement("div");
    row.className = "msg-row";

    const tsBtn = document.createElement("button");
    tsBtn.type = "button";
    tsBtn.className = "msg-ts-btn";
    tsBtn.textContent = formatTimestamp(msg.offset);
    tsBtn.title = `Jump to ${formatTimestamp(Math.max(0, msg.offset - leadIn))}`;
    tsBtn.addEventListener("click", () => jumpWithLeadIn(msg.offset, leadIn));

    const textWrap = document.createElement("span");
    textWrap.className = "msg-text";

    const authorBtn = document.createElement("button");
    authorBtn.type = "button";
    authorBtn.className = "msg-author-btn";
    authorBtn.textContent = msg.author;
    authorBtn.title = `View all messages sent by ${msg.author}`;
    authorBtn.addEventListener("click", () => searchUserFromClick(msg.authorLogin || msg.author));

    textWrap.append(authorBtn, ": ");
    appendHighlightedText(textWrap, msg.text, terms);

    if (showBurstBadge && msg.burstCount > 1) {
      const burstBadge = document.createElement("span");
      burstBadge.className = "burst-badge";
      burstBadge.textContent = `${msg.burstCount}×`;
      burstBadge.title = `${msg.burstCount} matching messages within 30s — showing the longest for context`;
      textWrap.append(" ", burstBadge);
    }

    row.append(tsBtn, textWrap);
    return row;
  }

  function renderMomentCard(match, terms, leadIn) {
    const card = document.createElement("div");
    card.className = "match-card";

    const topRow = document.createElement("div");
    topRow.className = "match-top";

    const timeWrap = document.createElement("div");
    timeWrap.className = "match-time-wrap";

    const jumpTarget = Math.max(0, match.startSeconds - leadIn);
    const startLabel = formatTimestamp(match.startSeconds);

    const timeBtn = document.createElement("button");
    timeBtn.type = "button";
    timeBtn.className = "time-jump-btn";
    timeBtn.textContent = `▶ ${startLabel}`;
    timeBtn.title =
      leadIn > 0
        ? `Jump to ${formatTimestamp(jumpTarget)} (${leadIn}s before chat reaction)`
        : `Jump to ${startLabel}`;
    timeBtn.addEventListener("click", () => jumpWithLeadIn(match.startSeconds, leadIn));
    timeWrap.appendChild(timeBtn);

    const spanSeconds = (match.endSeconds || match.startSeconds) - match.startSeconds;
    if (spanSeconds > 15) {
      const spanEl = document.createElement("span");
      spanEl.className = "time-span";
      spanEl.textContent = formatCompactSpan(spanSeconds);
      spanEl.title = `${startLabel} – ${formatTimestamp(match.endSeconds)}`;
      timeWrap.appendChild(spanEl);
    }

    const rightMeta = document.createElement("div");
    rightMeta.className = "match-actions";

    const countPill = document.createElement("span");
    countPill.className = "msg-count-pill";
    const count = match.messageCount || 1;
    countPill.textContent = `${count} ${count === 1 ? "msg" : "msgs"}`;

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "copy-link-btn";
    copyBtn.textContent = "Copy Link";
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(buildVodUrl(state.videoId, jumpTarget));
        copyBtn.textContent = "Copied!";
        setTimeout(() => {
          copyBtn.textContent = "Copy Link";
        }, 1500);
      } catch {
        showToast("Could not access clipboard.", true);
      }
    });

    rightMeta.append(countPill, copyBtn);
    topRow.append(timeWrap, rightMeta);
    card.appendChild(topRow);

    const titleEl = document.createElement("div");
    titleEl.className = "match-title";
    titleEl.textContent = match.title || "Matching Moment";
    card.appendChild(titleEl);

    if (match.reason) {
      const reasonEl = document.createElement("div");
      reasonEl.className = "match-reason";
      reasonEl.textContent = match.reason;
      card.appendChild(reasonEl);
    }

    if (Array.isArray(match.messages) && match.messages.length > 0) {
      const quotesWrap = document.createElement("div");
      quotesWrap.className = "quotes-wrap";
      const initialLimit = 4;

      const renderClusterMessages = (expanded) => {
        quotesWrap.innerHTML = "";
        const subset = expanded ? match.messages : match.messages.slice(0, initialLimit);
        for (const msg of subset) {
          quotesWrap.appendChild(createMessageRow(msg, terms, leadIn));
        }
        if (match.messages.length > initialLimit) {
          const toggleBtn = document.createElement("button");
          toggleBtn.type = "button";
          toggleBtn.className = "expand-msgs-btn";
          const extraCount = match.messages.length - initialLimit;
          toggleBtn.textContent = expanded
            ? "Show fewer messages"
            : `Show ${extraCount} more ${extraCount === 1 ? "entry" : "entries"} in this moment`;
          toggleBtn.addEventListener("click", () => renderClusterMessages(!expanded));
          quotesWrap.appendChild(toggleBtn);
        }
      };

      renderClusterMessages(false);
      card.appendChild(quotesWrap);
    }

    return card;
  }

  function renderResults(result) {
    if (!ui) return;
    ui.resultsEl.innerHTML = "";

    const leadIn = Number(result.leadInSeconds ?? state.settings.leadInSeconds) || 0;
    const isUserSearch = result.searchType === "user";
    const terms = Array.isArray(result.terms) ? result.terms : [];

    if (result.overview) {
      const overviewBox = document.createElement("div");
      overviewBox.className = "overview-box";
      overviewBox.textContent = result.overview;
      ui.resultsEl.appendChild(overviewBox);
    }

    const heatmap = renderTimelineHeatmap(result.timelineBuckets, leadIn, isUserSearch);
    if (heatmap) {
      ui.resultsEl.appendChild(heatmap);
    }

    const matches = Array.isArray(result.matches) ? result.matches : [];
    const individualMessages = Array.isArray(result.individualMessages)
      ? result.individualMessages
      : [];

    if (isUserSearch) {
      if (individualMessages.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-results";
        empty.textContent =
          'No messages found for that username. Try unchecking "Exact username" or click "Load Full Chat" above.';
        ui.resultsEl.appendChild(empty);
      } else {
        const feedCard = document.createElement("div");
        feedCard.className = "message-feed";
        for (const msg of individualMessages) {
          feedCard.appendChild(createMessageRow(msg, [], leadIn, { showBurstBadge: false }));
        }
        if (result.totalHits > individualMessages.length) {
          const capped = document.createElement("div");
          capped.className = "feed-note";
          capped.textContent = `Showing first ${individualMessages.length.toLocaleString()} of ${result.totalHits.toLocaleString()} messages from this user.`;
          feedCard.appendChild(capped);
        }
        ui.resultsEl.appendChild(feedCard);
      }
    } else if (matches.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-results";
      empty.textContent =
        'No chat messages matched. Try unchecking "Whole word" or clicking "Load Full Chat" above.';
      ui.resultsEl.appendChild(empty);
    } else if (state.keywordViewMode === "messages") {
      const feedCard = document.createElement("div");
      feedCard.className = "message-feed";
      for (const msg of individualMessages) {
        feedCard.appendChild(createMessageRow(msg, terms, leadIn));
      }
      const displayedTotal = Number(result.displayedHits ?? result.totalHits ?? 0);
      if (displayedTotal > individualMessages.length) {
        const capped = document.createElement("div");
        capped.className = "feed-note";
        capped.textContent = `Showing first ${individualMessages.length.toLocaleString()} of ${displayedTotal.toLocaleString()} entries. Switch to Moments view to see top spikes across the entire VOD.`;
        feedCard.appendChild(capped);
      }
      ui.resultsEl.appendChild(feedCard);
    } else {
      for (const match of matches) {
        ui.resultsEl.appendChild(renderMomentCard(match, terms, leadIn));
      }
    }

    if (state.cachedSummary?.scanMode === "smart") {
      const scanTip = document.createElement("div");
      scanTip.className = "result-footer";
      scanTip.textContent =
        "Searched Smart Scan sample · Click “Load Full Chat” above to fill skipped gaps.";
      ui.resultsEl.appendChild(scanTip);
    }
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM Mounting & Lifecycle
  // ---------------------------------------------------------------------------

  function createCheckboxOption(labelText, titleText, checked, onChange) {
    const label = document.createElement("label");
    label.className = "kw-check";
    label.title = titleText;
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = checked;
    input.addEventListener("change", () => onChange(input.checked));
    label.append(input, labelText);
    return { label, input };
  }

  function createPillButton(text, active, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = active ? "kw-pill-btn active" : "kw-pill-btn";
    btn.textContent = text;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function mountUi() {
    if (drawerHostEl) {
      syncButtonPlacement();
      return;
    }

    // 1. Compact trigger button in its own Shadow DOM host (docked in VOD chat header)
    buttonHostEl = document.createElement("div");
    buttonHostEl.id = BUTTON_HOST_ID;
    const buttonShadow = buttonHostEl.attachShadow({ mode: "open" });

    const btnStyle = document.createElement("style");
    btnStyle.textContent = BUTTON_CSS;
    const triggerBtn = document.createElement("button");
    triggerBtn.type = "button";
    triggerBtn.className = "trigger-btn";
    triggerBtn.textContent = "VOD Ctrl+F";
    triggerBtn.title = "Search this VOD's chat (Ctrl+Shift+F)";
    triggerBtn.addEventListener("click", () => setDrawerOpen(!state.isOpen));
    buttonShadow.append(btnStyle, triggerBtn);

    // 2. Search drawer + toast in a separate Shadow DOM host
    drawerHostEl = document.createElement("div");
    drawerHostEl.id = DRAWER_HOST_ID;
    const drawerShadow = drawerHostEl.attachShadow({ mode: "open" });

    const drawerStyle = document.createElement("style");
    drawerStyle.textContent = DRAWER_CSS;

    const drawer = document.createElement("aside");
    drawer.className = "drawer";
    drawer.hidden = true;
    drawer.setAttribute("aria-label", "VOD Ctrl+F Chat Search");

    // Drawer header
    const header = document.createElement("div");
    header.className = "drawer-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "title-wrap";

    const title = document.createElement("span");
    title.className = "title";
    title.textContent = "VOD Ctrl+F";

    const cacheRow = document.createElement("div");
    cacheRow.className = "cache-row";
    const cacheBadge = document.createElement("span");
    cacheBadge.className = "cache-badge";
    cacheBadge.textContent = "Not indexed yet";
    const reindexBtn = document.createElement("button");
    reindexBtn.type = "button";
    reindexBtn.className = "reindex-btn";
    reindexBtn.hidden = true;
    reindexBtn.addEventListener("click", runIndexUpgrade);
    cacheRow.append(cacheBadge, reindexBtn);
    titleWrap.append(title, cacheRow);

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "close-btn";
    closeBtn.textContent = "×";
    closeBtn.title = "Close (Esc)";
    closeBtn.addEventListener("click", () => setDrawerOpen(false));
    header.append(titleWrap, closeBtn);

    // Drawer body
    const body = document.createElement("div");
    body.className = "drawer-body";

    const modeTabs = document.createElement("div");
    modeTabs.className = "mode-tabs";
    const tabKeyword = document.createElement("button");
    tabKeyword.type = "button";
    tabKeyword.className = "mode-tab active";
    tabKeyword.textContent = "Keyword";
    tabKeyword.addEventListener("click", () => setSearchType("keyword"));

    const tabUser = document.createElement("button");
    tabUser.type = "button";
    tabUser.className = "mode-tab";
    tabUser.textContent = "User";
    tabUser.addEventListener("click", () => setSearchType("user"));
    modeTabs.append(tabKeyword, tabUser);

    const searchForm = document.createElement("form");
    searchForm.className = "search-form";
    const searchInput = document.createElement("input");
    searchInput.type = "text";
    searchInput.autocomplete = "off";
    searchInput.setAttribute("aria-label", "Search by keyword");
    shieldFromTwitchHotkeys(searchInput);

    const searchBtn = document.createElement("button");
    searchBtn.type = "submit";
    searchBtn.className = "btn-primary";
    searchBtn.textContent = "Find";
    searchForm.append(searchInput, searchBtn);
    searchForm.addEventListener("submit", (event) => {
      event.preventDefault();
      runSearch();
    });

    // Keyword options
    const keywordOptions = document.createElement("div");
    keywordOptions.className = "kw-options";

    const wholeWord = createCheckboxOption(
      "Whole word",
      'Match whole words only (e.g. "kai" will not match "bankai")',
      state.keywordWholeWord,
      (checked) => {
        state.keywordWholeWord = checked;
        rerunIfCached();
      }
    );

    const collapseBursts = createCheckboxOption(
      "30s dedupe",
      "Collapse repeated matches sent within 30s into the longest message for context",
      state.keywordCollapseBursts,
      (checked) => {
        state.keywordCollapseBursts = checked;
        rerunIfCached();
      }
    );

    const viewGroup = document.createElement("div");
    viewGroup.className = "kw-pill-group";
    const viewMomentsBtn = createPillButton("Moments", true, () => {
      state.keywordViewMode = "moments";
      updateOptionControls();
      if (state.lastResult?.searchType === "keyword") renderResults(state.lastResult);
    });
    const viewMessagesBtn = createPillButton("Every Message", false, () => {
      state.keywordViewMode = "messages";
      updateOptionControls();
      if (state.lastResult?.searchType === "keyword") renderResults(state.lastResult);
    });
    viewGroup.append(viewMomentsBtn, viewMessagesBtn);

    const sortWrap = document.createElement("div");
    sortWrap.className = "kw-pill-group";
    const sortMentionsBtn = createPillButton("Most Talked", true, () => {
      state.keywordSortBy = "mentions";
      updateOptionControls();
      rerunIfCached();
    });
    const sortTimeBtn = createPillButton("Timeline", false, () => {
      state.keywordSortBy = "time";
      updateOptionControls();
      rerunIfCached();
    });
    sortWrap.append(sortMentionsBtn, sortTimeBtn);
    keywordOptions.append(wholeWord.label, collapseBursts.label, viewGroup, sortWrap);

    // User options (never applies 30s dedupe)
    const userOptions = document.createElement("div");
    userOptions.className = "kw-options";
    userOptions.hidden = true;
    const exactUser = createCheckboxOption(
      "Exact username",
      'Match exact username (uncheck for partial matches, or separate multiple users with "|")',
      state.userExactMatch,
      (checked) => {
        state.userExactMatch = checked;
        rerunIfCached();
      }
    );
    const userNote = document.createElement("span");
    userNote.className = "kw-note";
    userNote.textContent = "All messages · no 30s dedupe";
    userOptions.append(exactUser.label, userNote);

    // Progress, error, and results containers
    const progressWrap = document.createElement("div");
    progressWrap.className = "progress-wrap";
    progressWrap.hidden = true;

    const progressTop = document.createElement("div");
    progressTop.className = "progress-top";
    const progressText = document.createElement("span");
    progressText.className = "progress-text";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-cancel";
    cancelBtn.textContent = "Cancel";
    cancelBtn.hidden = true;
    cancelBtn.addEventListener("click", cancelActiveRequest);
    progressTop.append(progressText, cancelBtn);

    const progressBar = document.createElement("div");
    progressBar.className = "progress-bar";
    const progressFill = document.createElement("div");
    progressFill.className = "progress-fill";
    progressBar.appendChild(progressFill);
    progressWrap.append(progressTop, progressBar);

    const errorBox = document.createElement("div");
    errorBox.className = "error-box";
    errorBox.hidden = true;

    const resultsEl = document.createElement("div");
    resultsEl.className = "results";

    body.append(
      modeTabs,
      searchForm,
      keywordOptions,
      userOptions,
      progressWrap,
      errorBox,
      resultsEl
    );
    drawer.append(header, body);

    const toast = document.createElement("div");
    toast.className = "toast";
    toast.hidden = true;

    drawerShadow.append(drawerStyle, drawer, toast);
    document.documentElement.appendChild(drawerHostEl);

    ui = {
      triggerBtn,
      drawer,
      cacheBadge,
      reindexBtn,
      tabKeyword,
      tabUser,
      keywordOptions,
      wholeWordCheckbox: wholeWord.input,
      collapseBurstsCheckbox: collapseBursts.input,
      viewMomentsBtn,
      viewMessagesBtn,
      sortWrap,
      sortMentionsBtn,
      sortTimeBtn,
      userOptions,
      exactUserCheckbox: exactUser.input,
      searchInput,
      searchBtn,
      progressWrap,
      progressText,
      progressFill,
      cancelBtn,
      errorBox,
      resultsEl,
      toast
    };

    setSearchType(state.searchType);
    updateOptionControls();
    syncButtonPlacement();
  }

  function unmountUi() {
    if (state.isBusy) cancelActiveRequest();
    if (state.port) {
      try {
        state.port.disconnect();
      } catch {
        // Ignore already-closed port
      }
      state.port = null;
    }
    buttonHostEl?.remove();
    drawerHostEl?.remove();
    buttonHostEl = null;
    drawerHostEl = null;
    ui = null;
    state.isOpen = false;
    state.isBusy = false;
    state.activeRequestId = null;
    state.cachedSummary = null;
    state.lastResult = null;
  }

  function handleRouteCheck() {
    const detectedVodId = extractVodIdFromUrl(location.href);
    if (detectedVodId === state.videoId) {
      if (detectedVodId && buttonHostEl) {
        syncButtonPlacement();
      }
      return;
    }

    state.videoId = detectedVodId;
    if (!detectedVodId) {
      unmountUi();
      return;
    }

    if (state.isBusy) cancelActiveRequest();
    state.cachedSummary = null;
    state.lastResult = null;
    mountUi();
    ui.resultsEl.innerHTML = "";
    hideError();
    hideProgress();
    setBusy(false);
    renderStatusHeader();
    requestVodStatus();
  }

  window.addEventListener("keydown", (event) => {
    if (!state.videoId || !ui) return;
    if (
      (event.ctrlKey || event.metaKey) &&
      event.shiftKey &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      event.stopPropagation();
      setDrawerOpen(!state.isOpen);
    } else if (event.key === "Escape" && state.isOpen) {
      setDrawerOpen(false);
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.vodCtrlF_settings && state.videoId) {
      requestVodStatus();
    }
  });

  window.addEventListener("popstate", handleRouteCheck);
  window.addEventListener("hashchange", handleRouteCheck);
  setInterval(handleRouteCheck, 800);
  handleRouteCheck();
})();
