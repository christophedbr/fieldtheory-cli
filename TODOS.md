# TODOs

## 1. Build LLM eval dataset from real scored bookmarks

**What:** After 2-3 weeks of running the tool, export 20-30 scored bookmarks with hand-verified relevance labels. Use as regression test baseline for prompt changes.

**Why:** Without this, prompt tweaks to the relevance scorer are blind — you can't tell if a change improved or degraded scoring quality. The mocked unit tests cover code paths but not prompt quality.

**Depends on:** Tool running in production for 2-3 weeks with `ft analyze`.

**Estimated effort:** 2-3 hours of labeling + test setup.

---

## 2. Add `ft promote <id>` command

**What:** CLI command that takes a bookmark ID, prompts for destination (wiki entity, wiki concept, backlog item), and generates the appropriate file with cross-links in the LifeOS vault.

**Why:** Closes the loop from "interesting bookmark" to "actionable knowledge" without manual file creation in Obsidian. Currently, high-value bookmarks are flagged in frontmatter but promotion is manual.

**Depends on:** v1 export working (`ft export --lifeos-dir`).

**Estimated effort:** 3-4 hours.

---

## 3. Add relevance score to `ft viz` terminal dashboard

**What:** Show score distribution (sparkline), top-scored bookmarks, noise ratio in the existing ANSI terminal dashboard.

**Why:** Quick daily glance at bookmark quality without opening Obsidian. The Telegram notification summarizes daily results, but `ft viz` gives richer exploration.

**Depends on:** Relevance scorer working (`ft analyze`).

**Estimated effort:** 1-2 hours (extend existing viz code in `bookmarks-viz.ts`).

---

## 4. Full article body extraction for linked URLs

**What:** Add readability-based text extraction (e.g., `@mozilla/readability` or similar) to the link crawler. Extract clean article text from blog posts and documentation pages.

**Why:** Enables the LLM relevance scorer to analyze linked content depth, not just OG tag summaries. Could significantly improve scoring for bookmarks that are mostly "check out this article" tweets.

**Depends on:** v1 link crawler working.

**Estimated effort:** 4-5 hours (readability lib + storage + prompt update). Medium risk — adds dependency, increases storage cost, paywalled/JS-rendered pages may fail.
