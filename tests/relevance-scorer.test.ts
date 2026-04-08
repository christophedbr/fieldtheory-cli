import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { RelevanceScore } from "../src/types.js";

describe("relevance-scorer", () => {
  describe("RelevanceScore type", () => {
    it("supports all verdict values", () => {
      const verdicts: RelevanceScore["verdict"][] = [
        "high-value",
        "medium",
        "low",
        "noise",
      ];

      for (const verdict of verdicts) {
        const score: RelevanceScore = {
          score: 50,
          verdict,
          reasoning: "test",
          actions: [],
          scoredAt: new Date().toISOString(),
        };
        assert.strictEqual(score.verdict, verdict);
      }
    });

    it("supports actions array", () => {
      const score: RelevanceScore = {
        score: 85,
        verdict: "high-value",
        reasoning: "Valuable AI tool with high engagement",
        actions: [
          "Try repo: owner/cool-tool — Fast inference engine",
          "Implement: streaming pattern from thread",
        ],
        scoredAt: "2026-04-08T12:00:00Z",
      };

      assert.strictEqual(score.actions.length, 2);
      assert.ok(score.actions[0].startsWith("Try repo:"));
    });
  });

  describe("score-to-verdict mapping", () => {
    it("maps scores to correct verdict ranges", () => {
      // Replicate the logic from relevance-scorer.ts
      function scoreToVerdict(
        score: number,
      ): "high-value" | "medium" | "low" | "noise" {
        if (score >= 70) return "high-value";
        if (score >= 40) return "medium";
        if (score >= 15) return "low";
        return "noise";
      }

      assert.strictEqual(scoreToVerdict(100), "high-value");
      assert.strictEqual(scoreToVerdict(70), "high-value");
      assert.strictEqual(scoreToVerdict(69), "medium");
      assert.strictEqual(scoreToVerdict(40), "medium");
      assert.strictEqual(scoreToVerdict(39), "low");
      assert.strictEqual(scoreToVerdict(15), "low");
      assert.strictEqual(scoreToVerdict(14), "noise");
      assert.strictEqual(scoreToVerdict(0), "noise");
    });
  });
});
