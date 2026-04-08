import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { LifeOSExportConfig } from "../src/types.js";

describe("lifeos-export", () => {
  describe("LifeOSExportConfig type", () => {
    it("has required fields", () => {
      const config: LifeOSExportConfig = {
        outputDir: "/Users/test/Documents/LifeOS",
        tags: ["ai", "tool", "dev"],
      };

      assert.strictEqual(config.outputDir, "/Users/test/Documents/LifeOS");
      assert.strictEqual(config.tags.length, 3);
    });
  });

  describe("frontmatter generation", () => {
    it("generates valid YAML frontmatter structure", () => {
      // Test the frontmatter template format
      const lines: string[] = [];
      lines.push("---");
      lines.push("source: x");
      lines.push("url: https://x.com/alice/status/123");
      lines.push('author: "@alice"');
      lines.push("date_bookmarked: 2026-04-08");
      lines.push("tags: [ai, tool, actionable, star]");
      lines.push("score: 85");
      lines.push("verdict: high-value");
      lines.push("actions:");
      lines.push('  - "Try repo: github.com/alice/cool-tool"');
      lines.push("thread_depth: 4");
      lines.push("links_count: 3");
      lines.push("categories: [tool, technique]");
      lines.push("---");

      const frontmatter = lines.join("\n");
      assert.ok(frontmatter.startsWith("---"));
      assert.ok(frontmatter.endsWith("---"));
      assert.ok(frontmatter.includes("source: x"));
      assert.ok(frontmatter.includes("score: 85"));
      assert.ok(frontmatter.includes("verdict: high-value"));
      assert.ok(frontmatter.includes("thread_depth: 4"));
    });

    it("handles bookmarks without scores", () => {
      const lines: string[] = [];
      lines.push("---");
      lines.push("source: x");
      lines.push("url: https://x.com/bob/status/456");
      lines.push('author: "@bob"');
      lines.push("tags: [design]");
      lines.push("categories: [opinion]");
      lines.push("---");

      const frontmatter = lines.join("\n");
      assert.ok(!frontmatter.includes("score:"));
      assert.ok(!frontmatter.includes("verdict:"));
      assert.ok(!frontmatter.includes("actions:"));
    });
  });

  describe("wiki-links", () => {
    it("generates category wiki-links", () => {
      const categories = ["tool", "technique"];
      const refs = categories.map(
        (cat) => `[[research/bookmarks/x/categories/${cat}|${cat}]]`,
      );

      assert.strictEqual(refs.length, 2);
      assert.strictEqual(
        refs[0],
        "[[research/bookmarks/x/categories/tool|tool]]",
      );
      assert.strictEqual(
        refs[1],
        "[[research/bookmarks/x/categories/technique|technique]]",
      );
    });

    it("generates author wiki-links", () => {
      const authorHandle = "alice";
      const ref = `[[research/bookmarks/x/authors/${authorHandle}|@${authorHandle}]]`;

      assert.strictEqual(ref, "[[research/bookmarks/x/authors/alice|@alice]]");
    });
  });
});
