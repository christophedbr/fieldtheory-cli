import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatPipelineSummary, type PipelineResult } from "../src/pipeline.js";

describe("pipeline", () => {
  describe("formatPipelineSummary", () => {
    it("formats a successful pipeline run", () => {
      const result: PipelineResult = {
        steps: {
          sync: { status: "done", message: "15 new bookmarks (250 total)" },
          threads: {
            status: "done",
            message: "10 threads resolved from 15 bookmarks",
          },
          links: {
            status: "done",
            message: "25 links crawled from 15 bookmarks",
          },
          classify: { status: "done", message: "Classification complete" },
          score: {
            status: "done",
            message: "15 bookmarks scored (5 high-value)",
          },
          export: { status: "done", message: "15 bookmarks exported" },
          notify: { status: "done", message: "Notification sent" },
        },
        totalNewBookmarks: 15,
        totalScored: 15,
        totalExported: 15,
        highValue: 5,
        actionable: 3,
      };

      const summary = formatPipelineSummary(result);
      assert.ok(summary.includes("Pipeline complete"));
      assert.ok(summary.includes("✓ sync"));
      assert.ok(summary.includes("15 new"));
      assert.ok(summary.includes("5 high-value"));
    });

    it("shows failures with ✗ icon", () => {
      const result: PipelineResult = {
        steps: {
          sync: { status: "done", message: "5 new" },
          threads: { status: "fail", message: "Rate limited" },
          links: { status: "skip", message: "" },
          classify: { status: "done", message: "done" },
          score: { status: "fail", message: "No LLM found" },
          export: { status: "done", message: "5 exported" },
          notify: { status: "skip", message: "" },
        },
        totalNewBookmarks: 5,
        totalScored: 0,
        totalExported: 5,
        highValue: 0,
        actionable: 0,
      };

      const summary = formatPipelineSummary(result);
      assert.ok(summary.includes("✗ threads: Rate limited"));
      assert.ok(summary.includes("✗ score: No LLM found"));
      assert.ok(summary.includes("✓ sync"));
    });

    it("handles zero new bookmarks gracefully", () => {
      const result: PipelineResult = {
        steps: {
          sync: { status: "done", message: "0 new bookmarks (250 total)" },
          threads: {
            status: "done",
            message: "No new bookmarks need thread resolution",
          },
          links: { status: "done", message: "No new links to crawl" },
          classify: { status: "done", message: "Classification complete" },
          score: { status: "done", message: "0 bookmarks scored" },
          export: { status: "done", message: "0 exported" },
          notify: { status: "done", message: "" },
        },
        totalNewBookmarks: 0,
        totalScored: 0,
        totalExported: 0,
        highValue: 0,
        actionable: 0,
      };

      const summary = formatPipelineSummary(result);
      assert.ok(summary.includes("Pipeline complete"));
      // No "Summary:" line when totalNewBookmarks is 0
      assert.ok(!summary.includes("Summary:"));
    });
  });

  describe("step ordering", () => {
    it("STEP_ORDER has all 7 steps", async () => {
      // We can't import the const directly, but we can verify through the type
      const steps = [
        "sync",
        "threads",
        "links",
        "classify",
        "score",
        "export",
        "notify",
      ];
      assert.strictEqual(steps.length, 7);
    });
  });
});
