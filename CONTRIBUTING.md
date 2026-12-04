# Contributing to VOD Ctrl+F

Thanks for your interest in contributing! This project intentionally uses **zero runtime dependencies and zero build tools** so anyone can inspect, edit, and load the extension directly from source.

## Local Setup

1. Clone the repository.
2. Load the extension in your browser:
   - **Firefox:** `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on...** → choose `manifest.json`.
   - **Chrome / Edge / Brave:** `chrome://extensions` → enable **Developer mode** → **Load unpacked** → choose the repo root folder.
3. After editing files, reload the extension and refresh any open Twitch VOD tab.

## Checks & Tests

Run these before opening a pull request (requires Node.js 20+, no `npm install` needed):

```bash
npm run check   # Validates manifest.json, package.json version match, asset paths, and JS syntax
npm test        # Runs unit tests under tests/
npm run pack    # Verifies clean cross-browser ZIP packaging into dist/
```

## Coding Conventions

- Keep dependencies at zero unless there is a compelling reason.
- Keep modules single-responsibility:
  - Put Twitch DOM selectors exclusively in `content/twitch-dom.js`.
  - Put Shadow DOM styles exclusively in `content/styles.js`.
  - Put pure search / processing logic in `src/` so it can be unit-tested in Node without browser globals.
- Never use `innerHTML` with untrusted Twitch chat text, usernames, or VOD titles—build DOM nodes with `textContent`.
- Keep changes compatible with **both Firefox and Chromium Manifest V3**.

## Updating Twitch GQL Constants

If Twitch rotates its persisted query hash for `VideoCommentsByOffsetOrCursor` (you'll see a `PersistedQueryNotFound` error):

1. Open any Twitch VOD with your browser's Network DevTools open and filter for `gql.twitch.tv`.
2. Inspect a request with `operationName: "VideoCommentsByOffsetOrCursor"` and copy its `extensions.persistedQuery.sha256Hash`.
3. Update `TWITCH_COMMENTS_SHA256` in `src/constants.js` and run `npm run check && npm test`.
