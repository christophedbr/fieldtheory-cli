import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";

// We test the helper logic without hitting the real API
import type { BookmarkRecord, ThreadMember } from "../src/types.js";

describe("thread-resolver", () => {
  it("returns empty thread when bookmark has no authorHandle", async () => {
    const { resolveThread } = await import("../src/thread-resolver.js");

    const bookmark: BookmarkRecord = {
      id: "123",
      tweetId: "123",
      url: "https://x.com/_/status/123",
      text: "test tweet",
      syncedAt: new Date().toISOString(),
    };

    const result = await resolveThread(bookmark, {
      csrfToken: "fake",
      maxDepth: 5,
    });

    assert.deepStrictEqual(result.thread, []);
    assert.strictEqual(result.apiCallsUsed, 0);
    assert.strictEqual(result.maxDepthReached, false);
  });

  it("ThreadMember type has required fields", () => {
    const member: ThreadMember = {
      id: "456",
      tweetId: "456",
      text: "reply text",
      depth: 1,
    };

    assert.strictEqual(member.id, "456");
    assert.strictEqual(member.depth, 1);
    assert.strictEqual(member.authorHandle, undefined);
    assert.strictEqual(member.links, undefined);
  });

  it("ThreadMember supports optional fields", () => {
    const member: ThreadMember = {
      id: "789",
      tweetId: "789",
      text: "reply with links",
      authorHandle: "alice",
      authorName: "Alice",
      postedAt: "2026-04-08T12:00:00Z",
      media: ["https://pbs.twimg.com/media/test.jpg"],
      links: ["https://github.com/alice/repo"],
      depth: 2,
    };

    assert.strictEqual(member.authorHandle, "alice");
    assert.strictEqual(member.links?.length, 1);
    assert.strictEqual(member.depth, 2);
  });
});
