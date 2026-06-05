/**
 * Pipeline orchestrator — chains sync → analyze → export → notify
 * into a single `ft pipeline` command.
 *
 * Pipeline:
 *   sync (existing) → threads → links → classify → score → export → notify
 *        │               │         │        │          │        │        │
 *        ▼               ▼         ▼        ▼          ▼        ▼        ▼
 *     fail?           fail?     fail?    fail?      fail?    fail?    fail?
 *     → stop          → warn    → warn   → warn    → warn   → warn   → warn
 *
 * Each step logs its result. `--from=<step>` allows resuming from a specific step.
 */

import { syncBookmarksGraphQL, syncGaps } from "./graphql-bookmarks.js";
import type { SyncOptions } from "./graphql-bookmarks.js";
import { buildIndex, classifyAndRebuild } from "./bookmarks-db.js";
import {
  classifyWithLlm,
  classifyDomainsWithLlm,
} from "./bookmark-classify-llm.js";
import { resolveEngine } from "./engine.js";
import { scoreRelevance } from "./relevance-scorer.js";
import { exportToLifeOS, updateLifeOSIndex } from "./lifeos-export.js";
import { readJsonLines } from "./fs.js";
import { twitterBookmarksCachePath } from "./paths.js";
import type { BookmarkRecord } from "./types.js";
import { resolveThreadsBatch } from "./thread-resolver.js";
import { crawlLinks, collectUrls } from "./link-crawler.js";
import { openDb, saveDb } from "./db.js";
import { twitterBookmarksIndexPath } from "./paths.js";
import { loadChromeSessionConfig } from "./config.js";
import { extractChromeXCookies } from "./chrome-cookies.js";
import { extractFirefoxXCookies } from "./firefox-cookies.js";

export type PipelineStep =
  | "sync"
  | "threads"
  | "links"
  | "classify"
  | "score"
  | "export"
  | "notify";

const STEP_ORDER: PipelineStep[] = [
  "sync",
  "threads",
  "links",
  "classify",
  "score",
  "export",
  "notify",
];

export interface PipelineOptions {
  /** Resume from this step (skip earlier steps). */
  from?: PipelineStep;
  /** LifeOS vault path for export. */
  lifeosDir?: string;
  /** Minimum relevance score for export (default: 0 = export all). */
  minScore?: number;
  /** Sync options pass-through. */
  syncOptions?: Partial<SyncOptions>;
  /** Thread resolution options. */
  maxThreadDepth?: number;
  maxThreadCalls?: number;
  /** Browser for cookie extraction. */
  browser?: string;
  /** Skip notification step. */
  skipNotify?: boolean;
  /** Progress callback. */
  onStep?: (
    step: PipelineStep,
    status: "start" | "done" | "skip" | "fail",
    message?: string,
  ) => void;
}

export interface PipelineResult {
  steps: Record<
    PipelineStep,
    { status: "done" | "skip" | "fail"; message: string }
  >;
  totalNewBookmarks: number;
  totalScored: number;
  totalExported: number;
  highValue: number;
  actionable: number;
}

function shouldRun(step: PipelineStep, from?: PipelineStep): boolean {
  if (!from) return true;
  return STEP_ORDER.indexOf(step) >= STEP_ORDER.indexOf(from);
}

export async function runPipeline(
  options: PipelineOptions = {},
): Promise<PipelineResult> {
  const result: PipelineResult = {
    steps: {
      sync: { status: "skip", message: "" },
      threads: { status: "skip", message: "" },
      links: { status: "skip", message: "" },
      classify: { status: "skip", message: "" },
      score: { status: "skip", message: "" },
      export: { status: "skip", message: "" },
      notify: { status: "skip", message: "" },
    },
    totalNewBookmarks: 0,
    totalScored: 0,
    totalExported: 0,
    highValue: 0,
    actionable: 0,
  };

  // Get auth credentials for sync + thread resolution
  let csrfToken: string | undefined;
  let cookieHeader: string | undefined;

  if (shouldRun("sync", options.from) || shouldRun("threads", options.from)) {
    try {
      const config = loadChromeSessionConfig({ browserId: options.browser });
      if (config.browser.cookieBackend === "firefox") {
        const cookies = extractFirefoxXCookies();
        csrfToken = cookies.csrfToken;
        cookieHeader = cookies.cookieHeader;
      } else {
        const cookies = extractChromeXCookies(
          config.chromeUserDataDir,
          config.chromeProfileDirectory,
          config.browser,
        );
        csrfToken = cookies.csrfToken;
        cookieHeader = cookies.cookieHeader;
      }
    } catch (err) {
      if (shouldRun("sync", options.from)) {
        const msg = `Cookie extraction failed: ${(err as Error).message}`;
        result.steps.sync = { status: "fail", message: msg };
        options.onStep?.("sync", "fail", msg);
        return result;
      }
    }
  }

  // ── Step 1: Sync ────────────────────────────────────────────────────
  if (shouldRun("sync", options.from)) {
    options.onStep?.("sync", "start");
    try {
      const syncResult = await syncBookmarksGraphQL({
        ...options.syncOptions,
        csrfToken,
        cookieHeader,
        onProgress: (p) => {
          if (p.done) {
            result.totalNewBookmarks = p.newAdded;
          }
        },
      });
      const msg = `${syncResult.added} new bookmarks (${syncResult.totalBookmarks} total)`;
      result.steps.sync = { status: "done", message: msg };
      result.totalNewBookmarks = syncResult.added;
      options.onStep?.("sync", "done", msg);

      // Also run gap-fill for quoted tweets
      await syncGaps({ delayMs: options.syncOptions?.delayMs ?? 300 });
    } catch (err) {
      const msg = `Sync failed: ${(err as Error).message}`;
      result.steps.sync = { status: "fail", message: msg };
      options.onStep?.("sync", "fail", msg);
      // Sync failure is fatal — can't proceed without bookmarks
      return result;
    }
  }

  // ── Step 2: Thread resolution ───────────────────────────────────────
  if (shouldRun("threads", options.from) && csrfToken) {
    options.onStep?.("threads", "start");
    try {
      // Build index first so we can query
      await buildIndex();

      // Load bookmarks that don't have thread data yet
      const dbPath = twitterBookmarksIndexPath();
      const db = await openDb(dbPath);

      try {
        // Ensure thread column exists
        try {
          db.run("ALTER TABLE bookmarks ADD COLUMN thread_json TEXT");
        } catch {
          /* exists */
        }

        const rows = db.exec(
          `SELECT id, tweet_id, url, text, author_handle, author_name,
                  conversation_id, in_reply_to_status_id, quoted_status_id
           FROM bookmarks
           WHERE thread_json IS NULL
           ORDER BY COALESCE(bookmarked_at, posted_at) DESC
           LIMIT 50`,
        );

        if (rows.length && rows[0].values.length > 0) {
          const bookmarks: BookmarkRecord[] = rows[0].values.map((r) => ({
            id: r[0] as string,
            tweetId: r[1] as string,
            url: r[2] as string,
            text: r[3] as string,
            authorHandle: (r[4] as string) ?? undefined,
            authorName: (r[5] as string) ?? undefined,
            syncedAt: new Date().toISOString(),
            conversationId: (r[6] as string) ?? undefined,
            inReplyToStatusId: (r[7] as string) ?? undefined,
            quotedStatusId: (r[8] as string) ?? undefined,
          }));

          const threadResults = await resolveThreadsBatch(bookmarks, {
            csrfToken,
            cookieHeader,
            maxDepth: options.maxThreadDepth ?? 20,
            maxThreadCalls: options.maxThreadCalls ?? 200,
            delayMs: options.syncOptions?.delayMs ?? 600,
          });

          // Store thread data in DB
          const stmt = db.prepare(
            "UPDATE bookmarks SET thread_json = ? WHERE id = ?",
          );
          let threadsResolved = 0;
          for (const [id, threadResult] of threadResults) {
            stmt.run([JSON.stringify(threadResult.thread), id]);
            if (threadResult.thread.length > 0) threadsResolved++;
          }
          stmt.free();
          saveDb(db, dbPath);

          const msg = `${threadsResolved} threads resolved from ${bookmarks.length} bookmarks`;
          result.steps.threads = { status: "done", message: msg };
          options.onStep?.("threads", "done", msg);
        } else {
          result.steps.threads = {
            status: "done",
            message: "No new bookmarks need thread resolution",
          };
          options.onStep?.(
            "threads",
            "done",
            "No new bookmarks need thread resolution",
          );
        }
      } finally {
        db.close();
      }
    } catch (err) {
      const msg = `Thread resolution failed: ${(err as Error).message}`;
      result.steps.threads = { status: "fail", message: msg };
      options.onStep?.("threads", "fail", msg);
      // Non-fatal — continue without threads
    }
  }

  // ── Step 3: Link crawling ──────────────────────────────────────────
  if (shouldRun("links", options.from)) {
    options.onStep?.("links", "start");
    try {
      const dbPath = twitterBookmarksIndexPath();
      const db = await openDb(dbPath);

      // Ensure link_meta column exists
      try {
        db.run("ALTER TABLE bookmarks ADD COLUMN link_meta_json TEXT");
      } catch {
        /* exists */
      }

      try {
        const rows = db.exec(
          `SELECT id, links_json, thread_json FROM bookmarks
           WHERE link_meta_json IS NULL AND links_json IS NOT NULL AND links_json != '[]'
           ORDER BY COALESCE(bookmarked_at, posted_at) DESC
           LIMIT 100`,
        );

        if (rows.length && rows[0].values.length > 0) {
          let totalCrawled = 0;

          for (const row of rows[0].values) {
            const id = row[0] as string;
            const linksJson = row[1] as string;
            const threadJson = row[2] as string | null;

            let links: string[] = [];
            try {
              links = JSON.parse(linksJson);
            } catch {
              continue;
            }

            let threadMembers: Array<{ links?: string[] }> = [];
            if (threadJson) {
              try {
                threadMembers = JSON.parse(threadJson);
              } catch {
                /* ignore */
              }
            }

            const allUrls = collectUrls({ links }, threadMembers);
            if (allUrls.length === 0) continue;

            const crawlResult = await crawlLinks(allUrls, { delayMs: 300 });

            // Store link metadata
            db.run("UPDATE bookmarks SET link_meta_json = ? WHERE id = ?", [
              JSON.stringify(crawlResult.links),
              id,
            ]);
            totalCrawled += crawlResult.links.length;
          }

          saveDb(db, dbPath);
          const msg = `${totalCrawled} links crawled from ${rows[0].values.length} bookmarks`;
          result.steps.links = { status: "done", message: msg };
          options.onStep?.("links", "done", msg);
        } else {
          result.steps.links = {
            status: "done",
            message: "No new links to crawl",
          };
          options.onStep?.("links", "done", "No new links to crawl");
        }
      } finally {
        db.close();
      }
    } catch (err) {
      const msg = `Link crawling failed: ${(err as Error).message}`;
      result.steps.links = { status: "fail", message: msg };
      options.onStep?.("links", "fail", msg);
      // Non-fatal
    }
  }

  // ── Step 4: Classification ─────────────────────────────────────────
  if (shouldRun("classify", options.from)) {
    options.onStep?.("classify", "start");
    try {
      // Regex classification first
      await classifyAndRebuild();

      // LLM classification for remaining
      try {
        const engine = await resolveEngine();
        await classifyWithLlm({ engine });
        await classifyDomainsWithLlm({ engine });
      } catch {
        // LLM not available — regex classification is fine
      }

      result.steps.classify = {
        status: "done",
        message: "Classification complete",
      };
      options.onStep?.("classify", "done", "Classification complete");
    } catch (err) {
      const msg = `Classification failed: ${(err as Error).message}`;
      result.steps.classify = { status: "fail", message: msg };
      options.onStep?.("classify", "fail", msg);
      // Non-fatal
    }
  }

  // ── Step 5: Relevance scoring ──────────────────────────────────────
  if (shouldRun("score", options.from)) {
    options.onStep?.("score", "start");
    try {
      const engine = await resolveEngine();
      const scoreResult = await scoreRelevance({ engine });

      result.totalScored = scoreResult.scored;
      result.highValue = scoreResult.highValue;
      const msg = `${scoreResult.scored} bookmarks scored (${scoreResult.highValue} high-value, ${scoreResult.medium} medium, ${scoreResult.low} low, ${scoreResult.noise} noise)`;
      result.steps.score = { status: "done", message: msg };
      options.onStep?.("score", "done", msg);
    } catch (err) {
      const msg = `Scoring failed: ${(err as Error).message}`;
      result.steps.score = { status: "fail", message: msg };
      options.onStep?.("score", "fail", msg);
      // Non-fatal — export without scores
    }
  }

  // ── Step 6: LifeOS export ─────────────────────────────────────────
  if (shouldRun("export", options.from) && options.lifeosDir) {
    options.onStep?.("export", "start");
    try {
      const exportResult = await exportToLifeOS({
        outputDir: options.lifeosDir,
        minScore: options.minScore ?? 0,
        force: true, // Always overwrite to include latest thread/link data
      });

      result.totalExported = exportResult.exported;
      result.actionable = exportResult.actionable;
      const msg = `${exportResult.exported} bookmarks exported (${exportResult.highValue} high-value, ${exportResult.actionable} actionable)`;
      result.steps.export = { status: "done", message: msg };
      options.onStep?.("export", "done", msg);

      // Update index
      await updateLifeOSIndex(options.lifeosDir);
    } catch (err) {
      const msg = `Export failed: ${(err as Error).message}`;
      result.steps.export = { status: "fail", message: msg };
      options.onStep?.("export", "fail", msg);
    }
  } else if (shouldRun("export", options.from) && !options.lifeosDir) {
    result.steps.export = {
      status: "skip",
      message: "No --lifeos-dir specified",
    };
    options.onStep?.("export", "skip", "No --lifeos-dir specified");
  }

  // ── Step 7: Notification ──────────────────────────────────────────
  if (shouldRun("notify", options.from) && !options.skipNotify) {
    options.onStep?.("notify", "start");
    // Notification is a simple summary — the actual Telegram send is done
    // via shell (clawdbot) in the LaunchAgent wrapper, not here.
    const summary = formatPipelineSummary(result);
    result.steps.notify = { status: "done", message: summary };
    options.onStep?.("notify", "done", summary);
  }

  return result;
}

export function formatPipelineSummary(result: PipelineResult): string {
  const lines: string[] = ["Pipeline complete:"];

  for (const [step, info] of Object.entries(result.steps)) {
    const icon =
      info.status === "done" ? "✓" : info.status === "fail" ? "✗" : "○";
    if (info.message) {
      lines.push(`  ${icon} ${step}: ${info.message}`);
    }
  }

  if (result.totalNewBookmarks > 0) {
    lines.push("");
    lines.push(
      `Summary: ${result.totalNewBookmarks} new, ${result.totalScored} scored, ${result.totalExported} exported`,
    );
    if (result.highValue > 0)
      lines.push(
        `  ${result.highValue} high-value, ${result.actionable} actionable`,
      );
  }

  return lines.join("\n");
}
