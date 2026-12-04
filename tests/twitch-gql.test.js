import assert from "node:assert/strict";
import test from "node:test";
import {
  fetchVideoMetadata,
  fetchVodChat,
  parseCommentNode
} from "../src/twitch-gql.js";

const FAST_RATE_LIMIT = {
  MAX_REQUESTS_PER_SECOND: 1000,
  BURST_CAPACITY: 20,
  CONCURRENCY: 1,
  RATE_LIMIT_WAIT_MS: 5,
  MAX_RATE_LIMIT_RETRIES: 3,
  SMART_SCAN_TARGET_PROBES: 4,
  MIN_SMART_STEP_SECONDS: 30
};

test("parseCommentNode extracts authorLogin and separates native emotes from plain text", () => {
  const parsed = parseCommentNode({
    id: "abc-1",
    contentOffsetSeconds: 594,
    commenter: { displayName: "ViewerOne", login: "viewerone" },
    message: {
      fragments: [
        { emote: { id: "e1" }, text: "Kappa" },
        { emote: null, text: " game awards hype" }
      ]
    }
  });

  assert.equal(parsed.id, "abc-1");
  assert.equal(parsed.offset, 594);
  assert.equal(parsed.author, "ViewerOne");
  assert.equal(parsed.authorLogin, "viewerone");
  assert.equal(parsed.text, "Kappa game awards hype");
  assert.equal(parsed.plainText, "game awards hype");
});

test("fetchVideoMetadata extracts title, lengthSeconds, channel, and sorted chapters", async () => {
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      data: {
        video: {
          id: "12345",
          title: "Big Stream",
          lengthSeconds: 7200,
          createdAt: "2026-12-03T00:00:00Z",
          owner: { id: "1", displayName: "Streamer", login: "streamer" },
          game: { displayName: "Just Chatting" },
          moments: {
            edges: [
              {
                node: {
                  positionMilliseconds: 3600000,
                  description: "Elden Ring",
                  details: { game: { displayName: "Elden Ring" } }
                }
              },
              {
                node: {
                  positionMilliseconds: 0,
                  description: "Just Chatting",
                  details: { game: { displayName: "Just Chatting" } }
                }
              }
            ]
          }
        }
      }
    })
  });

  const meta = await fetchVideoMetadata("12345", { fetchImpl: mockFetch });
  assert.equal(meta.id, "12345");
  assert.equal(meta.lengthSeconds, 7200);
  assert.equal(meta.chapters.length, 2);
  assert.equal(meta.chapters[0].name, "Just Chatting");
  assert.equal(meta.chapters[1].startSeconds, 3600);
});

test("fetchVodChat retries on silent HTTP 200 empty rate-limit page once comments were seen", async () => {
  let callCount = 0;

  const mockFetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    callCount += 1;

    if (callCount === 1) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            video: {
              comments: {
                edges: [
                  {
                    cursor: "cursor-page-2",
                    node: {
                      id: "m1",
                      contentOffsetSeconds: 10,
                      commenter: { displayName: "u1", login: "u1" },
                      message: { fragments: [{ emote: null, text: "hello chat" }] }
                    }
                  }
                ],
                pageInfo: { hasNextPage: true, hasPreviousPage: false }
              }
            }
          }
        })
      };
    }

    if (callCount === 2) {
      assert.equal(body.variables.cursor, "cursor-page-2");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            video: {
              comments: {
                edges: [],
                pageInfo: { hasNextPage: false, hasPreviousPage: false }
              }
            }
          }
        })
      };
    }

    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          video: {
            comments: {
              edges: [
                {
                  cursor: "cursor-end",
                  node: {
                    id: "m2",
                    contentOffsetSeconds: 45,
                    commenter: { displayName: "u2", login: "u2" },
                    message: { fragments: [{ emote: null, text: "game awards time" }] }
                  }
                }
              ],
              pageInfo: { hasNextPage: false, hasPreviousPage: true }
            }
          }
        }
      })
    };
  };

  const result = await fetchVodChat("12345", {
    lengthSeconds: 60,
    scanMode: "full",
    fetchImpl: mockFetch,
    rateLimitConfig: FAST_RATE_LIMIT
  });

  assert.equal(callCount, 3);
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[0].text, "hello chat");
  assert.equal(result.messages[1].text, "game awards time");
});

test("Smart Scan auto-promotes to full when no gaps are skipped on a quiet stream", async () => {
  const mockFetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.variables.contentOffsetSeconds === 0) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            video: {
              comments: {
                edges: [
                  {
                    cursor: "c1",
                    node: {
                      id: "q1",
                      contentOffsetSeconds: 5,
                      commenter: { displayName: "u1", login: "u1" },
                      message: { fragments: [{ emote: null, text: "start" }] }
                    }
                  },
                  {
                    cursor: "c2",
                    node: {
                      id: "q2",
                      contentOffsetSeconds: 55,
                      commenter: { displayName: "u2", login: "u2" },
                      message: { fragments: [{ emote: null, text: "past 30s step" }] }
                    }
                  }
                ],
                pageInfo: { hasNextPage: true, hasPreviousPage: false }
              }
            }
          }
        })
      };
    }

    assert.equal(body.variables.cursor, "c2");
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          video: {
            comments: {
              edges: [
                {
                  cursor: "c3",
                  node: {
                    id: "q3",
                    contentOffsetSeconds: 110,
                    commenter: { displayName: "u3", login: "u3" },
                    message: { fragments: [{ emote: null, text: "end of stream" }] }
                  }
                }
              ],
              pageInfo: { hasNextPage: false, hasPreviousPage: true }
            }
          }
        }
      })
    };
  };

  const result = await fetchVodChat("12345", {
    lengthSeconds: 120,
    scanMode: "smart",
    fetchImpl: mockFetch,
    rateLimitConfig: FAST_RATE_LIMIT
  });

  assert.equal(result.scanMode, "full");
  assert.equal(result.gaps.length, 0);
  assert.equal(result.messages.length, 3);
});

test("Smart Scan records skipped gaps and incremental Full Chat fills only those gaps", async () => {
  const seenRequests = [];

  const mockFetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    seenRequests.push(body.variables);

    // Smart Scan step 1 at t=0 only reaches t=10 (so [10..30] is skipped!)
    if (body.variables.contentOffsetSeconds === 0) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            video: {
              comments: {
                edges: [
                  {
                    cursor: "after-t10",
                    node: {
                      id: "s1",
                      contentOffsetSeconds: 10,
                      commenter: { displayName: "u1", login: "u1" },
                      message: { fragments: [{ emote: null, text: "smart msg 1" }] }
                    }
                  }
                ],
                pageInfo: { hasNextPage: true, hasPreviousPage: false }
              }
            }
          }
        })
      };
    }

    // Smart Scan step 2 hops to t=30 and finishes the VOD
    if (body.variables.contentOffsetSeconds === 30) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            video: {
              comments: {
                edges: [
                  {
                    cursor: "after-t50",
                    node: {
                      id: "s2",
                      contentOffsetSeconds: 50,
                      commenter: { displayName: "u2", login: "u2" },
                      message: { fragments: [{ emote: null, text: "smart msg 2" }] }
                    }
                  }
                ],
                pageInfo: { hasNextPage: false, hasPreviousPage: true }
              }
            }
          }
        })
      };
    }

    // Incremental Full Chat fills ONLY the saved gap cursor "after-t10"
    if (body.variables.cursor === "after-t10") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            video: {
              comments: {
                edges: [
                  {
                    cursor: "after-t22",
                    node: {
                      id: "gap-1",
                      contentOffsetSeconds: 22,
                      commenter: { displayName: "gapUser", login: "gapuser" },
                      message: { fragments: [{ emote: null, text: "missed in smart scan" }] }
                    }
                  },
                  {
                    cursor: "after-t31",
                    node: {
                      id: "s2",
                      contentOffsetSeconds: 50,
                      commenter: { displayName: "u2", login: "u2" },
                      message: { fragments: [{ emote: null, text: "smart msg 2" }] }
                    }
                  }
                ],
                pageInfo: { hasNextPage: false, hasPreviousPage: true }
              }
            }
          }
        })
      };
    }

    throw new Error(`Unexpected GQL request: ${JSON.stringify(body.variables)}`);
  };

  // Phase 1: Smart Scan
  const smartRes = await fetchVodChat("12345", {
    lengthSeconds: 60,
    scanMode: "smart",
    fetchImpl: mockFetch,
    rateLimitConfig: FAST_RATE_LIMIT
  });

  assert.equal(smartRes.scanMode, "smart");
  assert.equal(smartRes.messages.length, 2);
  assert.equal(smartRes.gaps.length, 1);
  assert.equal(smartRes.gaps[0].cursor, "after-t10");

  // Phase 2: Incremental Load Full Chat reuses smartRes.messages and only requests the gap!
  seenRequests.length = 0;
  const fullRes = await fetchVodChat("12345", {
    lengthSeconds: 60,
    scanMode: "full",
    existingMessages: smartRes.messages,
    existingGaps: smartRes.gaps,
    fetchImpl: mockFetch,
    rateLimitConfig: FAST_RATE_LIMIT
  });

  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0].cursor, "after-t10");
  assert.equal(fullRes.reusedCount, 2);
  assert.equal(fullRes.scanMode, "full");
  assert.equal(fullRes.gaps.length, 0);
  assert.deepEqual(
    fullRes.messages.map((m) => m.id),
    ["s1", "gap-1", "s2"]
  );
});
