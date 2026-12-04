import assert from "node:assert/strict";
import test from "node:test";
import {
  buildVodTimestampUrl,
  extractVodIdFromUrl,
  formatDurationCompact,
  formatTimestamp,
  formatTwitchOffsetParam,
  parseTimestampToSeconds
} from "../src/time-utils.js";

test("formatTimestamp formats HH:MM:SS and handles edge values", () => {
  assert.equal(formatTimestamp(0), "00:00:00");
  assert.equal(formatTimestamp(65), "00:01:05");
  assert.equal(formatTimestamp(6130), "01:42:10");
  assert.equal(formatTimestamp(-42), "00:00:00");
  assert.equal(formatTimestamp(65, { alwaysIncludeHours: false }), "01:05");
});

test("formatTwitchOffsetParam and buildVodTimestampUrl produce valid Twitch links", () => {
  assert.equal(formatTwitchOffsetParam(6125), "1h42m5s");
  assert.equal(
    buildVodTimestampUrl("2948109573", 6125),
    "https://www.twitch.tv/videos/2948109573?t=1h42m5s"
  );
});

test("parseTimestampToSeconds handles numbers, HH:MM:SS, MM:SS, and Twitch hms", () => {
  assert.equal(parseTimestampToSeconds(123.9), 123);
  assert.equal(parseTimestampToSeconds("01:42:10"), 6130);
  assert.equal(parseTimestampToSeconds("42:10"), 2530);
  assert.equal(parseTimestampToSeconds("1h42m10s"), 6130);
  assert.equal(parseTimestampToSeconds("450"), 450);
  assert.equal(parseTimestampToSeconds("not a time"), null);
});

test("extractVodIdFromUrl parses standard and legacy Twitch VOD URLs", () => {
  assert.equal(extractVodIdFromUrl("https://www.twitch.tv/videos/2948109573"), "2948109573");
  assert.equal(
    extractVodIdFromUrl("https://www.twitch.tv/videos/2948109573?t=01h02m03s"),
    "2948109573"
  );
  assert.equal(extractVodIdFromUrl("https://www.twitch.tv/lirik/video/2948109573"), "2948109573");
  assert.equal(extractVodIdFromUrl("https://www.twitch.tv/lirik"), null);
  assert.equal(extractVodIdFromUrl("https://example.com/videos/12345"), null);
});

test("formatDurationCompact formats hours, minutes, and seconds cleanly", () => {
  assert.equal(formatDurationCompact(15212), "4h 13m");
  assert.equal(formatDurationCompact(185), "3m 5s");
  assert.equal(formatDurationCompact(45), "45s");
});
