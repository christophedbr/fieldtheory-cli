/**
 * LifeOS export — generates Obsidian-compatible markdown files from
 * scored bookmarks, with LifeOS frontmatter and wiki-links.
 *
 * Output: <configurable>/research/bookmarks/x/<date>-<author>-<slug>.md
 *
 * Pipeline:
 *   scored bookmarks → generate frontmatter → body (thread + links) → wiki-links → write
 */

import fs from "node:fs";
import path from "node:path";
import { ensureDir, writeMd } from "./fs.js";
import {
  listBookmarks,
  countBookmarks,
  type BookmarkTimelineItem,
} from "./bookmarks-db.js";
import { openDb } from "./db.js";
import { twitterBookmarksIndexPath } from "./paths.js";
import { slug } from "./md.js";

export interface LifeOSExportOptions {
  outputDir: string;
  force?: boolean;
  minScore?: number;
  onProgress?: (status: string) => void;
}

export interface LifeOSExportResult {
  exported: number;
  skipped: number;
  total: number;
  highValue: number;
  actionable: number;
  elapsed: number;
}

interface EnrichedBookmark extends BookmarkTimelineItem {
  relevanceScore: number | null;
  relevanceVerdict: string | null;
  relevanceReasoning: string | null;
  actions: string[];
  threadMembers: Array<{
    text: string;
    authorHandle?: string;
    postedAt?: string | null;
    links?: string[];
  }>;
  linkMeta: Array<{
    url: string;
    title?: string;
    description?: string;
    github?: {
      owner: string;
      repo: string;
      description?: string;
      stars?: number;
      language?: string;
    };
  }>;
}

function bookmarkFilename(b: EnrichedBookmark): string {
  const date = (b.postedAt ?? b.bookmarkedAt ?? "").slice(0, 10) || "undated";
  const author = b.authorHandle ? slug(b.authorHandle) : "unknown";
  const textSlug = slug(b.text.slice(0, 50)) || b.id;
  return `${date}-${author}-${textSlug}.md`;
}

function buildLifeOSMd(b: EnrichedBookmark): string {
  const lines: string[] = [];

  // ── Frontmatter ─────────────────────────────────────────────────────
  lines.push("---");
  lines.push("source: x");
  lines.push(`url: ${b.url}`);
  if (b.authorHandle) lines.push(`author: "@${b.authorHandle}"`);
  if (b.bookmarkedAt)
    lines.push(`date_bookmarked: ${b.bookmarkedAt.slice(0, 10)}`);
  if (b.postedAt) lines.push(`date_posted: ${b.postedAt.slice(0, 10)}`);

  // Tags — merge categories + priority tags
  const tags: string[] = [];
  for (const cat of b.categories) tags.push(cat);
  for (const dom of b.domains) tags.push(dom);
  if (b.relevanceVerdict === "high-value") tags.push("star");
  if (b.actions.length > 0) tags.push("actionable");
  if (b.threadMembers.length > 0) tags.push("thread");
  if (b.githubUrls.length > 0) tags.push("tool");
  if (tags.length > 0) lines.push(`tags: [${[...new Set(tags)].join(", ")}]`);

  // Relevance
  if (b.relevanceScore !== null) lines.push(`score: ${b.relevanceScore}`);
  if (b.relevanceVerdict) lines.push(`verdict: ${b.relevanceVerdict}`);

  // Actions
  if (b.actions.length > 0) {
    lines.push("actions:");
    for (const action of b.actions) {
      lines.push(`  - "${action.replace(/"/g, '\\"')}"`);
    }
  }

  // Thread & link counts
  if (b.threadMembers.length > 0)
    lines.push(`thread_depth: ${b.threadMembers.length}`);
  if (b.linkMeta.length > 0) lines.push(`links_count: ${b.linkMeta.length}`);

  // GitHub repos
  const githubRepos = b.linkMeta
    .filter((l) => l.github)
    .map((l) => `${l.github!.owner}/${l.github!.repo}`);
  if (githubRepos.length > 0) {
    lines.push("github_repos:");
    for (const repo of githubRepos) {
      lines.push(`  - ${repo}`);
    }
  }

  lines.push(`categories: [${b.categories.join(", ")}]`);
  lines.push("---");
  lines.push("");

  // ── Title ───────────────────────────────────────────────────────────
  const author = b.authorHandle ? `@${b.authorHandle}` : "Unknown";
  lines.push(`# ${author}`);
  lines.push("");

  // ── Body ────────────────────────────────────────────────────────────
  lines.push(b.text);
  lines.push("");

  // ── Thread ──────────────────────────────────────────────────────────
  if (b.threadMembers.length > 0) {
    lines.push("## Thread");
    lines.push("");
    for (const member of b.threadMembers) {
      lines.push(`> ${member.text}`);
      if (member.links && member.links.length > 0) {
        for (const link of member.links) {
          lines.push(`> - ${link}`);
        }
      }
      lines.push("");
    }
  }

  // ── Links with metadata ─────────────────────────────────────────────
  if (b.linkMeta.length > 0) {
    lines.push("## Links");
    for (const link of b.linkMeta) {
      if (link.github) {
        const stars = link.github.stars ? ` ★${link.github.stars}` : "";
        const lang = link.github.language ? ` (${link.github.language})` : "";
        const desc = link.github.description
          ? ` — ${link.github.description}`
          : "";
        lines.push(
          `- [${link.github.owner}/${link.github.repo}](${link.url})${stars}${lang}${desc}`,
        );
      } else if (link.title) {
        const desc = link.description
          ? ` — ${link.description.slice(0, 100)}`
          : "";
        lines.push(`- [${link.title}](${link.url})${desc}`);
      } else {
        lines.push(`- ${link.url}`);
      }
    }
    lines.push("");
  } else if (b.links.length > 0) {
    lines.push("## Links");
    for (const link of b.links) lines.push(`- ${link}`);
    lines.push("");
  }

  // ── Actions ─────────────────────────────────────────────────────────
  if (b.actions.length > 0) {
    lines.push("## Actions");
    for (const action of b.actions) {
      lines.push(`- [ ] ${action}`);
    }
    lines.push("");
  }

  // ── Relevance ───────────────────────────────────────────────────────
  if (b.relevanceReasoning) {
    lines.push(
      `> **Score:** ${b.relevanceScore}/100 (${b.relevanceVerdict}) — ${b.relevanceReasoning}`,
    );
    lines.push("");
  }

  // ── Wiki-links ──────────────────────────────────────────────────────
  const refs: string[] = [];
  for (const cat of b.categories)
    refs.push(`[[research/bookmarks/x/categories/${slug(cat)}|${cat}]]`);
  if (b.authorHandle)
    refs.push(
      `[[research/bookmarks/x/authors/${slug(b.authorHandle)}|@${b.authorHandle}]]`,
    );

  if (refs.length > 0) {
    lines.push("## Related");
    for (const ref of refs) lines.push(`- ${ref}`);
    lines.push("");
  }

  // ── Source ──────────────────────────────────────────────────────────
  lines.push(`[Original tweet](${b.url})`);
  lines.push("");

  return lines.join("\n");
}

function parseJsonSafe<T>(value: unknown): T | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export async function exportToLifeOS(
  options: LifeOSExportOptions,
): Promise<LifeOSExportResult> {
  const progress =
    options.onProgress ?? ((s: string) => process.stderr.write(s + "\n"));
  const startTime = Date.now();
  const bookmarksDir = path.join(
    options.outputDir,
    "research",
    "bookmarks",
    "x",
  );

  await ensureDir(bookmarksDir);

  // Open DB to get enriched data
  const dbPath = twitterBookmarksIndexPath();
  const db = await openDb(dbPath);

  try {
    // Query all bookmarks with enrichment data
    const rows = db.exec(
      `SELECT
        b.id, b.tweet_id, b.url, b.text,
        b.author_handle, b.author_name, b.author_profile_image_url,
        b.posted_at, b.bookmarked_at,
        b.categories, b.primary_category,
        b.domains, b.primary_domain,
        b.github_urls, b.links_json,
        b.media_count, b.link_count,
        b.like_count, b.repost_count, b.reply_count,
        b.quote_count, b.bookmark_count, b.view_count,
        b.relevance_score, b.relevance_verdict, b.relevance_reasoning,
        b.actions_json, b.thread_json, b.link_meta_json
      FROM bookmarks b
      ORDER BY COALESCE(b.bookmarked_at, b.posted_at) DESC`,
    );

    if (!rows.length || !rows[0].values.length) {
      return {
        exported: 0,
        skipped: 0,
        total: 0,
        highValue: 0,
        actionable: 0,
        elapsed: 0,
      };
    }

    // Track existing files to skip unless --force
    const existingFiles = new Set<string>();
    if (!options.force) {
      try {
        const files = fs.readdirSync(bookmarksDir);
        for (const f of files) {
          if (f.endsWith(".md")) existingFiles.add(f);
        }
      } catch {
        /* dir may not exist yet */
      }
    }

    const total = rows[0].values.length;
    let exported = 0;
    let skipped = 0;
    let highValue = 0;
    let actionable = 0;

    progress(`Exporting ${total} bookmarks to LifeOS (${bookmarksDir})...`);

    for (const row of rows[0].values) {
      const parseCsv = (v: unknown): string[] =>
        typeof v === "string" && v.trim()
          ? v
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];

      const parseJsonArray = (v: unknown): string[] => {
        if (typeof v !== "string" || !v.trim()) return [];
        try {
          const arr = JSON.parse(v);
          return Array.isArray(arr)
            ? arr.filter((s): s is string => typeof s === "string")
            : [];
        } catch {
          return [];
        }
      };

      const relevanceScore = row[23] as number | null;
      const minScore = options.minScore ?? 0;
      if (relevanceScore !== null && relevanceScore < minScore) {
        skipped++;
        continue;
      }

      const enriched: EnrichedBookmark = {
        id: row[0] as string,
        tweetId: row[1] as string,
        url: row[2] as string,
        text: row[3] as string,
        authorHandle: (row[4] as string) ?? undefined,
        authorName: (row[5] as string) ?? undefined,
        authorProfileImageUrl: (row[6] as string) ?? undefined,
        postedAt: (row[7] as string) ?? null,
        bookmarkedAt: (row[8] as string) ?? null,
        categories: parseCsv(row[9]),
        primaryCategory: (row[10] as string) ?? null,
        domains: parseCsv(row[11]),
        primaryDomain: (row[12] as string) ?? null,
        githubUrls: parseJsonArray(row[13]),
        links: parseJsonArray(row[14]),
        mediaCount: Number(row[15] ?? 0),
        linkCount: Number(row[16] ?? 0),
        likeCount: row[17] as number | null,
        repostCount: row[18] as number | null,
        replyCount: row[19] as number | null,
        quoteCount: row[20] as number | null,
        bookmarkCount: row[21] as number | null,
        viewCount: row[22] as number | null,
        relevanceScore: row[23] as number | null,
        relevanceVerdict: row[24] as string | null,
        relevanceReasoning: row[25] as string | null,
        actions: parseJsonArray(row[26]),
        threadMembers: parseJsonSafe(row[27]) ?? [],
        linkMeta: parseJsonSafe(row[28]) ?? [],
      };

      const filename = bookmarkFilename(enriched);

      if (!options.force && existingFiles.has(filename)) {
        skipped++;
        continue;
      }

      const content = buildLifeOSMd(enriched);
      const filePath = path.join(bookmarksDir, filename);
      await writeMd(filePath, content);
      exported++;

      if (enriched.relevanceVerdict === "high-value") highValue++;
      if (enriched.actions.length > 0) actionable++;

      if (exported % 50 === 0) {
        progress(`  ${exported}/${total} exported...`);
      }
    }

    const elapsed = Math.round((Date.now() - startTime) / 1000);
    return { exported, skipped, total, highValue, actionable, elapsed };
  } finally {
    db.close();
  }
}

/**
 * Update the LifeOS bookmark index file with a summary of all exported bookmarks.
 */
export async function updateLifeOSIndex(outputDir: string): Promise<void> {
  const bookmarksDir = path.join(outputDir, "research", "bookmarks", "x");
  const indexPath = path.join(bookmarksDir, "_index.md");

  let files: string[];
  try {
    files = fs
      .readdirSync(bookmarksDir)
      .filter((f) => f.endsWith(".md") && f !== "_index.md");
  } catch {
    return;
  }

  const lines: string[] = [
    "---",
    "title: X Bookmarks Index",
    `updated: ${new Date().toISOString().slice(0, 10)}`,
    `total: ${files.length}`,
    "---",
    "",
    "# X Bookmarks",
    "",
    `Total: ${files.length} bookmarks`,
    "",
    "## Recent",
    "",
  ];

  // List most recent 20 files (sorted by name = date prefix)
  const sorted = files.sort().reverse().slice(0, 20);
  for (const file of sorted) {
    const name = file.replace(".md", "");
    lines.push(`- [[${name}]]`);
  }

  lines.push("");
  await writeMd(indexPath, lines.join("\n"));
}
