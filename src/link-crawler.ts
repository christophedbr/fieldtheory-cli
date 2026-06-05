/**
 * Link crawler -- fetches metadata for external URLs found in bookmarks
 * and their threads.
 *
 * Pipeline:
 *   links[] from bookmark + thread
 *        |
 *        +-- GitHub URL? -> GitHub API enrichment (stars, desc, lang)
 *        +-- Regular URL -> fetch HTML, extract OG tags
 *
 * Fail-open: each URL gets a 5s timeout. On failure, store
 * { url, status: 'failed', error } so we can retry later.
 */

import type { LinkMeta } from "./types.js";

const GITHUB_REPO_RE = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)/;
const FETCH_TIMEOUT_MS = 5000;
const USER_AGENT =
  "Mozilla/5.0 (compatible; FieldTheory/1.0; +https://github.com/afar1/fieldtheory-cli)";

// -- OG tag extraction ──────────────────────────────────────────────────

function extractOgTags(html: string): {
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
} {
  const result: {
    title?: string;
    description?: string;
    image?: string;
    siteName?: string;
  } = {};

  // Extract <meta property="og:..." content="..."> tags
  const metaRe =
    /<meta\s+(?:[^>]*?\s+)?(?:property|name)\s*=\s*["'](?:og:|twitter:)(title|description|image|site_name)["']\s+(?:[^>]*?\s+)?content\s*=\s*["']([^"']*)["'][^>]*>/gi;
  let match;
  while ((match = metaRe.exec(html)) !== null) {
    const key = match[1].toLowerCase();
    const value = match[2];
    if (key === "title" && !result.title)
      result.title = decodeHtmlEntities(value);
    if (key === "description" && !result.description)
      result.description = decodeHtmlEntities(value);
    if (key === "image" && !result.image) result.image = value;
    if (key === "site_name" && !result.siteName)
      result.siteName = decodeHtmlEntities(value);
  }

  // Also try reversed attribute order: content before property
  const metaReReversed =
    /<meta\s+(?:[^>]*?\s+)?content\s*=\s*["']([^"']*)["']\s+(?:[^>]*?\s+)?(?:property|name)\s*=\s*["'](?:og:|twitter:)(title|description|image|site_name)["'][^>]*>/gi;
  while ((match = metaReReversed.exec(html)) !== null) {
    const value = match[1];
    const key = match[2].toLowerCase();
    if (key === "title" && !result.title)
      result.title = decodeHtmlEntities(value);
    if (key === "description" && !result.description)
      result.description = decodeHtmlEntities(value);
    if (key === "image" && !result.image) result.image = value;
    if (key === "site_name" && !result.siteName)
      result.siteName = decodeHtmlEntities(value);
  }

  // Fallback to <title> tag if no OG title
  if (!result.title) {
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (titleMatch) result.title = decodeHtmlEntities(titleMatch[1].trim());
  }

  return result;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/");
}

// -- GitHub API enrichment ──────────────────────────────────────────────

async function fetchGitHubRepo(
  owner: string,
  repo: string,
): Promise<LinkMeta["github"] | null> {
  try {
    const response = await fetch(
      `https://api.github.com/repos/${owner}/${repo}`,
      {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/vnd.github.v3+json",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );

    if (!response.ok) return null;

    const data = (await response.json()) as any;
    return {
      owner,
      repo,
      description: data.description ?? undefined,
      stars: data.stargazers_count ?? undefined,
      language: data.language ?? undefined,
      topics: Array.isArray(data.topics) ? data.topics : undefined,
    };
  } catch {
    return null;
  }
}

// -- Single URL fetch ───────────────────────────────────────────────────

async function fetchUrlMeta(url: string): Promise<LinkMeta> {
  const now = new Date().toISOString();

  // Check if it's a GitHub repo URL
  const githubMatch = url.match(GITHUB_REPO_RE);
  if (githubMatch) {
    const [, owner, rawRepo] = githubMatch;
    // Strip .git suffix and any trailing path segments beyond owner/repo
    const repo = rawRepo.replace(/\.git$/, "");

    try {
      // Fetch OG tags from GitHub page
      const response = await fetch(url, {
        headers: { "User-Agent": USER_AGENT },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        redirect: "follow",
      });

      let ogTags: ReturnType<typeof extractOgTags> = {};
      if (response.ok) {
        const html = await response.text();
        ogTags = extractOgTags(html);
      }

      // Enrich with GitHub API
      const github = await fetchGitHubRepo(owner, repo);

      return {
        url,
        status: github ? "ok" : "partial",
        title: ogTags.title ?? `${owner}/${repo}`,
        description: github?.description ?? ogTags.description,
        image: ogTags.image,
        siteName: "GitHub",
        github: github ?? { owner, repo },
        fetchedAt: now,
      };
    } catch (err) {
      return {
        url,
        status: "failed",
        error: (err as Error).message,
        github: { owner, repo },
        fetchedAt: now,
      };
    }
  }

  // Regular URL -- fetch OG tags only
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
    });

    if (!response.ok) {
      return {
        url,
        status: "failed",
        error: `HTTP ${response.status}`,
        fetchedAt: now,
      };
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html")) {
      return {
        url,
        status: "partial",
        title: url,
        fetchedAt: now,
      };
    }

    // Only read first 50KB to avoid huge pages
    const reader = response.body?.getReader();
    if (!reader) {
      return { url, status: "partial", fetchedAt: now };
    }

    let html = "";
    const decoder = new TextDecoder();
    let bytesRead = 0;
    const maxBytes = 50 * 1024;

    while (bytesRead < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      html += decoder.decode(value, { stream: true });
      bytesRead += value.length;
    }
    reader.cancel();

    const ogTags = extractOgTags(html);
    const hasContent = ogTags.title || ogTags.description;

    return {
      url,
      status: hasContent ? "ok" : "partial",
      ...ogTags,
      fetchedAt: now,
    };
  } catch (err) {
    return {
      url,
      status: "failed",
      error: (err as Error).message,
      fetchedAt: now,
    };
  }
}

// -- Batch crawler ──────────────────────────────────────────────────────

export interface CrawlOptions {
  delayMs?: number;
  onProgress?: (status: {
    done: number;
    total: number;
    ok: number;
    failed: number;
  }) => void;
}

export interface CrawlResult {
  links: LinkMeta[];
  ok: number;
  partial: number;
  failed: number;
  elapsed: number;
}

/**
 * Crawl a list of URLs and extract metadata.
 * De-duplicates URLs, respects delay between requests.
 */
export async function crawlLinks(
  urls: string[],
  options: CrawlOptions = {},
): Promise<CrawlResult> {
  const delayMs = options.delayMs ?? 300;
  const startTime = Date.now();

  // De-duplicate and filter out t.co shortlinks
  const uniqueUrls = [...new Set(urls)].filter((u) => !u.includes("t.co/"));

  const links: LinkMeta[] = [];
  let ok = 0;
  let partial = 0;
  let failed = 0;

  for (let i = 0; i < uniqueUrls.length; i++) {
    const meta = await fetchUrlMeta(uniqueUrls[i]);
    links.push(meta);

    if (meta.status === "ok") ok++;
    else if (meta.status === "partial") partial++;
    else failed++;

    options.onProgress?.({
      done: i + 1,
      total: uniqueUrls.length,
      ok,
      failed,
    });

    if (i < uniqueUrls.length - 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return {
    links,
    ok,
    partial,
    failed,
    elapsed: Math.round((Date.now() - startTime) / 1000),
  };
}

/**
 * Extract all unique URLs from a bookmark and its thread members.
 */
export function collectUrls(
  bookmark: { links?: string[] },
  threadMembers: Array<{ links?: string[] }>,
): string[] {
  const urls = new Set<string>();

  for (const link of bookmark.links ?? []) {
    if (link && !link.includes("t.co/")) urls.add(link);
  }

  for (const member of threadMembers) {
    for (const link of member.links ?? []) {
      if (link && !link.includes("t.co/")) urls.add(link);
    }
  }

  return [...urls];
}
