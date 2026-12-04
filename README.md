# VOD Ctrl+F

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-9147ff.svg)](manifest.json)
[![Browsers](https://img.shields.io/badge/Browsers-Firefox%20%7C%20Chrome%20%7C%20Edge%20%7C%20Brave-blue.svg)](#installation)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-00db84.svg)](package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A lightweight, 100% local cross-browser extension that adds **Ctrl+F search for Twitch VOD chat replay**. Find the exact moments chat talked about a topic, streamer, or meme—or inspect every message sent by a specific viewer—and jump straight to the timestamp in the video player.

---

## Features

- **Keyword & Mention Search**
  - Search single words, multi-word phrases, exact quotes (`"game awards"`), or `|` / `OR` aliases (`caedrel | pedro`).
  - **Whole word** mode prevents short names (like `kai`) from matching unrelated words (like `bankai`).
  - **30s dedupe (enabled by default):** Collapses repeated mentions sent within 30 seconds into the single longest, most context-rich message (with a `20×` burst badge), while preserving real mention volume in the heatmap and spike ranking.
  - Switch between **Moments** (grouped spikes sorted by **Most Talked** or **Timeline**) and **Every Message**.
- **User Message Search**
  - Switch to the **User** tab—or click any chatter's username in Keyword results—to see **every message** they sent in chronological order (no 30s dedupe).
  - Strips leading `@` automatically, matches both display names and Twitch logins, supports **Exact username** toggling, and supports multiple users via `|`.
- **Clickable Timeline Heatmap**
  - Displays a visual spike bar across the entire VOD (`00:00:00` → end). Click any bar to jump right to that moment.
- **Gap-Aware Smart Scan + Incremental Full Chat**
  - **Smart Scan (default):** Adaptively samples across the full VOD in ~15–20 seconds and automatically marks quieter streams as **Full chat** if zero messages were skipped.
  - **Load Full Chat:** Reuses all messages Smart Scan already downloaded and only fetches the skipped gaps.
- **Reaction Lead-in Jump**
  - Automatically jumps slightly earlier (default `-15s`, configurable) because Twitch chat typically reacts 10–20 seconds after the streamer speaks.
- **Local Cache with Daily Auto-Cleanup**
  - Caches indexed VODs locally in IndexedDB for instant follow-up searches and automatically expires cached entries after **24 hours** (configurable: Daily / 7 Days / Manual).
- **Zero Build Step & Zero External Servers**
  - Pure vanilla JavaScript with zero third-party packages, zero analytics, and zero API keys required.

---

## Installation

The same source folder and packaged zip work on **Firefox**, **Chrome**, **Edge**, and **Brave**.

### Firefox (Quick Test — Temporary)

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...** and select `manifest.json`.
3. Open the **VOD Ctrl+F** toolbar popup and click **Grant Twitch Access** if prompted.

### Firefox (Permanent Install)

Standard Release Firefox requires permanent add-ons to be signed by Mozilla (free and automated for private/unlisted extensions):

1. Build the archive:
   ```bash
   npm run pack
   ```
2. Go to the [Mozilla Add-on Developer Hub](https://addons.mozilla.org/developers/) → **Submit a New Add-on** → choose **On your own** (unlisted) and upload `dist/VOD_CtrlF-v1.0.0.zip`.
3. Download the signed `.xpi` file (~1–2 minutes) and drag-and-drop it into Firefox.

*(On **Firefox Developer Edition / Nightly / ESR**, you can alternatively set `xpinstall.signatures.required` to `false` in `about:config`, rename the `.zip` to `.xpi`, and drag it into Firefox.)*

### Chrome / Edge / Brave

1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select this repository folder (or extract `dist/VOD_CtrlF-v1.0.0.zip` and load the extracted folder).

---

## Usage & Query Syntax

1. Open any Twitch VOD (`https://www.twitch.tv/videos/<id>`).
2. Click the compact **VOD Ctrl+F** button on the right side of the VOD chat header—or press **`Ctrl+Shift+F`** (`Cmd+Shift+F` on macOS).
3. Pick **Keyword** or **User**, enter a query, and press **Enter**.
4. Click any **`▶ HH:MM:SS`** button, individual message timestamp, or timeline spike bar to seek the player immediately.

| Mode | Example Query | What It Matches |
| :--- | :--- | :--- |
| **Keyword** | `kai cenat` | Messages containing both `kai` and `cenat` |
| **Keyword** | `"game awards"` | Messages containing the exact phrase `game awards` |
| **Keyword** | `caedrel \| pedro` | Messages containing either `caedrel` OR `pedro` |
| **Keyword** | `kai` + **Whole word** | Matches `kai` / `@kai` without matching `bankai` |
| **User** | `@ludwig` or `ludwig` | Every message sent by `ludwig` (chronological, no dedupe) |
| **User** | `user1 \| user2` | Every message sent by either user in chronological order |

---

## Architecture

```text
├── manifest.json                 # Cross-browser Manifest V3 definition
├── background/
│   └── service-worker.js         # Indexing orchestrator, port messaging, daily cleanup alarm
├── content/
│   ├── styles.js                 # Isolated Shadow DOM CSS (header button + drawer)
│   ├── twitch-dom.js             # Twitch VOD URL parser, chat header locator, <video> seeker
│   └── content.js                # Drawer UI, keyboard shortcuts, and SPA route watcher
├── popup/
│   ├── popup.html / .css / .js   # Settings (scan mode, lead-in, cache TTL) & cache manager
├── src/
│   ├── constants.js              # Shared defaults, rate-limit config, and Twitch GQL constants
│   ├── twitch-gql.js             # Twitch GQL client (metadata + gap-aware Smart/Full chat)
│   ├── chat-processor.js         # Keyword search, 30s burst collapsing, and user search
│   ├── cache-store.js            # IndexedDB LRU + TTL cache
│   └── time-utils.js             # Pure timestamp and VOD URL utilities
├── scripts/
│   ├── check.mjs                 # Manifest, asset, and JS syntax validator
│   └── pack.mjs                  # Zero-dependency cross-platform ZIP packager
└── tests/                        # Node native test runner unit tests
```

---

## Development

Requires **Node.js 20+** (no `npm install` needed):

```bash
npm run check   # Validate manifest.json, package.json, asset refs, and JS syntax
npm test        # Run unit tests
npm run pack    # Build dist/VOD_CtrlF-v<version>.zip
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on local debugging and updating Twitch selectors or GQL hashes.

---

## Privacy & Notes

- **100% Local:** All chat indexing, searching, and caching happen locally inside your browser. The extension only contacts `https://gql.twitch.tv/gql` to read public VOD metadata and chat replay.
- **Twitch GQL Notice:** Because Twitch's official Helix API does not provide a VOD chat replay endpoint, this extension uses Twitch's public internal GraphQL operation (`VideoCommentsByOffsetOrCursor`). If Twitch ever rotates its persisted query hash, update `TWITCH_COMMENTS_SHA256` in [`src/constants.js`](src/constants.js).

## License

[MIT](LICENSE)
