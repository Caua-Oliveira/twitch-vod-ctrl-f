/**
 * Isolated Shadow DOM stylesheets for the VOD chat header button and search drawer.
 * Loaded before `content/content.js` via manifest `content_scripts`.
 */

(() => {
  const FONT_SANS =
    '"Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Inter, Arial, sans-serif';
  const FONT_MONO =
    'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

  const BUTTON_CSS = `
    :host {
      all: initial;
      display: inline-flex;
      align-items: center;
    }

    .trigger-btn {
      font-family: ${FONT_SANS};
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 24px;
      padding: 0 7px;
      background: #9147ff;
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 5px;
      font-size: 11px;
      font-weight: 700;
      line-height: 1;
      white-space: nowrap;
      cursor: pointer;
      transition: background-color 0.15s ease, border-color 0.15s ease;
    }

    .trigger-btn:hover {
      background: #772ce8;
    }

    .trigger-btn.open {
      background: #26262c;
      border-color: #9147ff;
    }

    .trigger-btn.floating-fallback {
      position: fixed;
      top: 60px;
      right: 44px;
      z-index: 2147483000;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
    }
  `;

  const DRAWER_CSS = `
    :host {
      all: initial;
      color: #efeff1;
    }

    * {
      box-sizing: border-box;
    }

    .drawer,
    .toast {
      font-family: ${FONT_SANS};
    }

    button,
    input {
      font-family: inherit;
    }

    .drawer {
      position: fixed;
      top: 102px;
      right: 8px;
      width: 340px;
      max-width: calc(100vw - 20px);
      max-height: calc(100vh - 114px);
      z-index: 2147483000;
      background: #18181b;
      border: 1px solid #2e2e35;
      border-radius: 12px;
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .drawer[hidden] {
      display: none;
    }

    .drawer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 14px 10px;
      background: #1f1f23;
      border-bottom: 1px solid #2e2e35;
      gap: 8px;
    }

    .title-wrap {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .title {
      font-size: 14px;
      font-weight: 700;
      color: #efeff1;
    }

    .cache-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .cache-badge {
      font-size: 11px;
      color: #adadb8;
    }

    .cache-badge.ready {
      color: #00db84;
    }

    .reindex-btn {
      background: none;
      border: none;
      color: #bf94ff;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      padding: 0;
    }

    .reindex-btn:hover:not(:disabled) {
      text-decoration: underline;
    }

    .reindex-btn:disabled {
      opacity: 0.45;
      cursor: default;
    }

    .close-btn {
      background: transparent;
      border: none;
      color: #adadb8;
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      padding: 4px 6px;
      border-radius: 6px;
    }

    .close-btn:hover {
      background: #2e2e35;
      color: #ffffff;
    }

    .drawer-body {
      padding: 12px 14px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow-y: auto;
    }

    .mode-tabs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px;
      background: #0e0e10;
      border: 1px solid #2e2e35;
      border-radius: 8px;
      padding: 3px;
    }

    .mode-tab {
      background: transparent;
      color: #adadb8;
      border: none;
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 0.15s ease, color 0.15s ease;
    }

    .mode-tab.active {
      background: #9147ff;
      color: #ffffff;
    }

    .search-form {
      display: flex;
      gap: 6px;
    }

    input[type="text"] {
      flex: 1;
      min-width: 0;
      background: #0e0e10;
      color: #efeff1;
      border: 1px solid #383842;
      border-radius: 7px;
      padding: 8px 10px;
      font-size: 13px;
      outline: none;
    }

    input[type="text"]:focus {
      border-color: #9147ff;
    }

    .btn-primary {
      background: #9147ff;
      color: #ffffff;
      border: none;
      border-radius: 7px;
      padding: 8px 13px;
      font-size: 12.5px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
    }

    .btn-primary:hover:not(:disabled) {
      background: #772ce8;
    }

    .btn-primary:disabled {
      opacity: 0.5;
      cursor: default;
    }

    .btn-cancel {
      background: #2c2c34;
      color: #efeff1;
      border: 1px solid #3f3f4a;
      border-radius: 7px;
      padding: 5px 10px;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }

    .btn-cancel:hover {
      border-color: #eb445a;
      color: #ff8c9b;
    }

    .kw-options {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-start;
      gap: 8px 12px;
      font-size: 11.5px;
      color: #adadb8;
    }

    .kw-options[hidden] {
      display: none;
    }

    .kw-check {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      cursor: pointer;
      user-select: none;
    }

    .kw-check input {
      margin: 0;
      accent-color: #9147ff;
      cursor: pointer;
    }

    .kw-note {
      font-size: 11px;
      color: #8c8c9c;
    }

    .kw-pill-group {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      background: #0e0e10;
      border: 1px solid #2e2e35;
      border-radius: 6px;
      padding: 2px;
    }

    .kw-pill-group[hidden] {
      display: none;
    }

    .kw-pill-btn {
      background: transparent;
      border: none;
      color: #adadb8;
      font-size: 11px;
      font-weight: 600;
      padding: 3px 7px;
      border-radius: 4px;
      cursor: pointer;
    }

    .kw-pill-btn.active {
      background: #2f2f38;
      color: #efeff1;
    }

    .progress-wrap {
      background: #1f1f23;
      border: 1px solid #2e2e35;
      border-radius: 8px;
      padding: 9px 10px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .progress-wrap[hidden] {
      display: none;
    }

    .progress-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .progress-text {
      font-size: 11.5px;
      color: #dedee3;
    }

    .progress-bar {
      width: 100%;
      height: 6px;
      background: #0e0e10;
      border-radius: 999px;
      overflow: hidden;
    }

    .progress-fill {
      height: 100%;
      width: 0%;
      background: linear-gradient(90deg, #9147ff, #bf94ff);
      transition: width 0.25s ease;
    }

    .error-box {
      background: rgba(235, 68, 90, 0.14);
      border: 1px solid rgba(235, 68, 90, 0.45);
      color: #ffadb8;
      border-radius: 8px;
      padding: 9px 10px;
      font-size: 12px;
      line-height: 1.4;
    }

    .error-box[hidden] {
      display: none;
    }

    .results {
      display: flex;
      flex-direction: column;
      gap: 9px;
    }

    .overview-box {
      background: #1f1f23;
      border-left: 3px solid #9147ff;
      border-radius: 6px;
      padding: 8px 10px;
      font-size: 12px;
      color: #dedee3;
      line-height: 1.45;
    }

    .empty-results {
      font-size: 12px;
      color: #adadb8;
      padding: 8px 2px;
      line-height: 1.45;
    }

    .heatmap-wrap {
      background: #1f1f23;
      border: 1px solid #2e2e35;
      border-radius: 8px;
      padding: 8px 10px 7px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }

    .heatmap-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11px;
      font-weight: 600;
      color: #dedee3;
    }

    .heatmap-hint {
      font-weight: 400;
      color: #adadb8;
    }

    .heatmap-bars {
      height: 40px;
      display: flex;
      align-items: flex-end;
      gap: 2px;
      padding: 3px 0 1px;
    }

    .heatmap-bar {
      flex: 1;
      min-width: 2px;
      border: none;
      border-radius: 2px 2px 0 0;
      padding: 0;
      background: #2a2a32;
      cursor: default;
    }

    .heatmap-bar.active {
      background: linear-gradient(180deg, #bf94ff, #9147ff);
      cursor: pointer;
    }

    .heatmap-bar.active:hover {
      background: #d6bcff;
    }

    .heatmap-axis {
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      font-family: ${FONT_MONO};
      color: #848494;
    }

    .match-card {
      background: #1f1f23;
      border: 1px solid #2e2e35;
      border-radius: 9px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      transition: border-color 0.15s ease;
    }

    .match-card:hover {
      border-color: #464654;
    }

    .match-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }

    .match-time-wrap {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .time-jump-btn {
      background: rgba(145, 71, 255, 0.22);
      color: #d6bcff;
      border: 1px solid rgba(145, 71, 255, 0.55);
      border-radius: 6px;
      padding: 4px 8px;
      font-family: ${FONT_MONO};
      font-size: 11.5px;
      font-weight: 700;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
    }

    .time-jump-btn:hover {
      background: #9147ff;
      color: #ffffff;
    }

    .time-span {
      font-size: 11px;
      color: #8c8c9e;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .match-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .msg-count-pill {
      background: #272730;
      color: #c9c9d4;
      border: 1px solid #383844;
      border-radius: 5px;
      padding: 3px 6px;
      font-size: 10.5px;
      font-weight: 600;
      white-space: nowrap;
      flex-shrink: 0;
    }

    .copy-link-btn {
      background: transparent;
      border: 1px solid #34343d;
      color: #adadb8;
      border-radius: 5px;
      padding: 3px 7px;
      font-size: 11px;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
    }

    .copy-link-btn:hover {
      color: #efeff1;
      border-color: #545463;
    }

    .match-title {
      font-size: 13px;
      font-weight: 700;
      color: #efeff1;
    }

    .match-reason {
      font-size: 12px;
      color: #c7c7d1;
      line-height: 1.4;
    }

    .quotes-wrap {
      display: flex;
      flex-direction: column;
      gap: 5px;
      margin-top: 2px;
      padding-top: 6px;
      border-top: 1px solid #2b2b33;
    }

    .msg-row {
      display: flex;
      align-items: flex-start;
      gap: 7px;
      font-size: 11.5px;
      line-height: 1.38;
    }

    .msg-ts-btn {
      flex-shrink: 0;
      background: #26262e;
      color: #c8a8ff;
      border: 1px solid #383844;
      border-radius: 4px;
      padding: 1px 5px;
      font-family: ${FONT_MONO};
      font-size: 10.5px;
      font-weight: 600;
      cursor: pointer;
    }

    .msg-ts-btn:hover {
      background: #9147ff;
      border-color: #9147ff;
      color: #ffffff;
    }

    .msg-text {
      color: #c7c7d1;
      word-break: break-word;
    }

    .msg-author-btn {
      background: none;
      border: none;
      padding: 0;
      color: #efeff1;
      font-weight: 700;
      font-size: inherit;
      cursor: pointer;
    }

    .msg-author-btn:hover {
      color: #bf94ff;
      text-decoration: underline;
    }

    .match-hl {
      background: rgba(145, 71, 255, 0.35);
      color: #ffffff;
      border-radius: 3px;
      padding: 0 2px;
    }

    .burst-badge {
      display: inline-block;
      background: rgba(145, 71, 255, 0.2);
      color: #d6bcff;
      border: 1px solid rgba(145, 71, 255, 0.4);
      border-radius: 999px;
      font-size: 10px;
      font-weight: 700;
      padding: 0 5px;
      vertical-align: middle;
    }

    .expand-msgs-btn {
      align-self: flex-start;
      background: none;
      border: none;
      color: #bf94ff;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 0 0;
      cursor: pointer;
    }

    .expand-msgs-btn:hover {
      text-decoration: underline;
    }

    .message-feed {
      background: #1f1f23;
      border: 1px solid #2e2e35;
      border-radius: 9px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .feed-note {
      font-size: 11px;
      color: #adadb8;
      padding-top: 6px;
      border-top: 1px solid #2e2e35;
    }

    .result-footer {
      font-size: 11px;
      color: #7d7d8a;
      text-align: right;
      padding-top: 2px;
    }

    .toast {
      position: fixed;
      bottom: 22px;
      right: 22px;
      z-index: 2147483001;
      background: #202026;
      color: #efeff1;
      border: 1px solid #9147ff;
      border-radius: 8px;
      padding: 8px 13px;
      font-size: 12.5px;
      font-weight: 600;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
    }

    .toast.error {
      border-color: #eb445a;
      color: #ffadb8;
    }

    .toast[hidden] {
      display: none;
    }
  `;

  globalThis.VodCtrlFStyles = Object.freeze({
    BUTTON_CSS,
    DRAWER_CSS
  });
})();
