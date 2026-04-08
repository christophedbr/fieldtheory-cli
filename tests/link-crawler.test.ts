import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { collectUrls } from "../src/link-crawler.js";

describe("link-crawler", () => {
  describe("collectUrls", () => {
    it("collects urls from bookmark and thread members", () => {
      const bookmark = {
        links: ["https://example.com", "https://github.com/owner/repo"],
      };
      const thread = [
        { links: ["https://docs.example.com"] },
        { links: ["https://github.com/owner/repo"] }, // duplicate
      ];

      const urls = collectUrls(bookmark, thread);
      assert.strictEqual(urls.length, 3);
      assert.ok(urls.includes("https://example.com"));
      assert.ok(urls.includes("https://github.com/owner/repo"));
      assert.ok(urls.includes("https://docs.example.com"));
    });

    it("filters out t.co shortlinks", () => {
      const bookmark = {
        links: ["https://t.co/abc123", "https://example.com"],
      };
      const urls = collectUrls(bookmark, []);
      assert.strictEqual(urls.length, 1);
      assert.strictEqual(urls[0], "https://example.com");
    });

    it("handles empty inputs", () => {
      assert.deepStrictEqual(collectUrls({}, []), []);
      assert.deepStrictEqual(collectUrls({ links: [] }, []), []);
      assert.deepStrictEqual(
        collectUrls({ links: undefined }, [{ links: undefined }]),
        [],
      );
    });

    it("deduplicates urls across bookmark and thread", () => {
      const bookmark = { links: ["https://example.com"] };
      const thread = [
        { links: ["https://example.com"] },
        { links: ["https://example.com"] },
      ];

      const urls = collectUrls(bookmark, thread);
      assert.strictEqual(urls.length, 1);
    });
  });
});
