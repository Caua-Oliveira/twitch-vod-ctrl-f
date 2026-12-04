import assert from "node:assert/strict";
import test from "node:test";
import {
  collapseMessageBursts,
  searchMessagesByKeyword,
  searchMessagesByUser
} from "../src/chat-processor.js";

test("searchMessagesByKeyword clusters nearby matches and ranks busiest clusters first", () => {
  const messages = [
    { id: "1", offset: 120, author: "u1", authorLogin: "u1", text: "game awards soon", plainText: "game awards soon" },
    { id: "2", offset: 3600, author: "u2", authorLogin: "u2", text: "watching the game awards now", plainText: "watching the game awards now" },
    { id: "3", offset: 3615, author: "u3", authorLogin: "u3", text: "game awards trailers are hype", plainText: "game awards trailers are hype" },
    { id: "4", offset: 3640, author: "u4", authorLogin: "u4", text: "best game awards show ever", plainText: "best game awards show ever" }
  ];

  const result = searchMessagesByKeyword(messages, "game awards", {
    lengthSeconds: 4000,
    collapseWindowSeconds: 0
  });
  assert.equal(result.matches.length, 2);
  assert.equal(result.totalHits, 4);
  assert.equal(result.matches[0].startSeconds, 3600);
  assert.equal(result.matches[0].messageCount, 3);
  assert.equal(result.matches[0].messages.length, 3);
  assert.equal(result.matches[0].messages[1].offset, 3615);
  assert.equal(result.matches[0].confidence, "medium");
  assert.equal(result.matches[1].startSeconds, 120);
  assert.equal(result.individualMessages.length, 4);
  assert.equal(result.individualMessages[0].offset, 120);
  assert.ok(result.timelineBuckets.length > 0);
  assert.equal(
    result.timelineBuckets.reduce((sum, b) => sum + b.count, 0),
    4
  );
});

test("collapseMessageBursts keeps the longest context-rich message within 30s and ignores repeated-word spam", () => {
  const burstMessages = [];
  for (let i = 0; i < 18; i++) {
    burstMessages.push({
      id: `spam-${i}`,
      offset: 100 + i,
      author: `u${i}`,
      authorLogin: `u${i}`,
      text: "kai cenat",
      plainText: "kai cenat"
    });
  }
  burstMessages.push({
    id: "repeat-spam",
    offset: 119,
    author: "spammer",
    authorLogin: "spammer",
    text: "kai cenat kai cenat kai cenat kai cenat kai cenat kai cenat",
    plainText: "kai cenat kai cenat kai cenat kai cenat kai cenat kai cenat"
  });
  burstMessages.push({
    id: "context",
    offset: 125,
    author: "helpfulViewer",
    authorLogin: "helpfulviewer",
    text: "wait is he talking about kai cenat winning streamer of the year?",
    plainText: "wait is he talking about kai cenat winning streamer of the year?"
  });
  // Message sent > 30s after burst start (100 + 30 = 130) starts a fresh burst
  burstMessages.push({
    id: "next-burst",
    offset: 145,
    author: "laterViewer",
    authorLogin: "laterviewer",
    text: "kai cenat subathon clip was hilarious",
    plainText: "kai cenat subathon clip was hilarious"
  });

  const collapsed = collapseMessageBursts(burstMessages, 30);
  assert.equal(collapsed.length, 2);
  assert.equal(collapsed[0].offset, 100);
  assert.equal(collapsed[0].burstCount, 20);
  assert.equal(collapsed[0].author, "helpfulViewer");
  assert.equal(
    collapsed[0].text,
    "wait is he talking about kai cenat winning streamer of the year?"
  );
  assert.equal(collapsed[1].offset, 145);
  assert.equal(collapsed[1].burstCount, 1);

  const searchRes = searchMessagesByKeyword(burstMessages, "kai cenat", { lengthSeconds: 300 });
  assert.equal(searchRes.totalHits, 21);
  assert.equal(searchRes.displayedHits, 2);
  assert.equal(searchRes.individualMessages.length, 2);
  assert.equal(searchRes.individualMessages[0].burstCount, 20);
  assert.equal(searchRes.matches[0].messageCount, 21);
  assert.equal(searchRes.matches[0].messages.length, 2);
});

test("searchMessagesByKeyword supports wholeWord, OR aliases, and chronological sort", () => {
  const messages = [
    { id: "1", offset: 100, author: "u1", authorLogin: "u1", text: "bankai is cool", plainText: "bankai is cool" },
    { id: "2", offset: 200, author: "u2", authorLogin: "u2", text: "@kai just went live", plainText: "@kai just went live" },
    { id: "3", offset: 1500, author: "u3", authorLogin: "u3", text: "pedro is casting worlds", plainText: "pedro is casting worlds" },
    { id: "4", offset: 1510, author: "u4", authorLogin: "u4", text: "caedrel reacting to this", plainText: "caedrel reacting to this" }
  ];

  const wholeRes = searchMessagesByKeyword(messages, "kai", { wholeWord: true });
  assert.equal(wholeRes.totalHits, 1);
  assert.equal(wholeRes.individualMessages[0].offset, 200);

  const aliasRes = searchMessagesByKeyword(messages, "caedrel | pedro | kai", {
    wholeWord: true,
    sortBy: "time"
  });
  assert.equal(aliasRes.totalHits, 3);
  assert.equal(aliasRes.matches.length, 2);
  assert.equal(aliasRes.matches[0].startSeconds, 200);
  assert.equal(aliasRes.matches[1].startSeconds, 1500);
});

test("searchMessagesByUser returns every message chronologically without 30s dedupe", () => {
  const messages = [
    { id: "1", offset: 100, author: "MarcusFenixCSS", authorLogin: "marcusfenixcss", text: "PREZOH" },
    { id: "2", offset: 105, author: "MarcusFenixCSS", authorLogin: "marcusfenixcss", text: "PREZOH" },
    { id: "3", offset: 112, author: "MarcusFenixCSS", authorLogin: "marcusfenixcss", text: "that edit was sick" },
    { id: "4", offset: 120, author: "OtherUser", authorLogin: "otheruser", text: "hi MarcusFenixCSS" },
    { id: "5", offset: 300, author: "釈迦", authorLogin: "fps_shaka", text: "gg" }
  ];

  // Strips leading @, matches case-insensitively, keeps ALL 3 messages even within 12 seconds
  const exactRes = searchMessagesByUser(messages, "@marcusfenixcss", {
    exactMatch: true,
    lengthSeconds: 600
  });
  assert.equal(exactRes.totalHits, 3);
  assert.equal(exactRes.individualMessages.length, 3);
  assert.deepEqual(
    exactRes.individualMessages.map((m) => m.offset),
    [100, 105, 112]
  );
  assert.equal(exactRes.individualMessages[0].burstCount, 1);
  assert.equal(
    exactRes.timelineBuckets.reduce((sum, b) => sum + b.count, 0),
    3
  );

  // Matches localized display name via ASCII authorLogin
  const loginRes = searchMessagesByUser(messages, "fps_shaka", { exactMatch: true });
  assert.equal(loginRes.totalHits, 1);
  assert.equal(loginRes.individualMessages[0].author, "釈迦");

  // Exact miss gives partial suggestion; partial search finds them
  const missRes = searchMessagesByUser(messages, "marcus", { exactMatch: true });
  assert.equal(missRes.totalHits, 0);
  assert.ok(missRes.overview.includes("MarcusFenixCSS"));

  const partialRes = searchMessagesByUser(messages, "marcus | shaka", { exactMatch: false });
  assert.equal(partialRes.totalHits, 4);
});
