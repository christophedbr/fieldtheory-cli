/**
 * Thread resolver — fetches the author's self-thread starting from a
 * bookmarked tweet, going DOWN through their replies.
 *
 * Pipeline:
 *   [Bookmarked tweet by @alice]
 *        |
 *        +-- @alice reply 1  -> KEEP (same author)
 *        +-- @alice reply 2  -> KEEP + expand quoted tweet
 *        +-- @random reply   -> SKIP (different author)
 *        +-- (no more @alice replies -> STOP)
 */

import type {
  BookmarkRecord,
  ThreadMember,
  QuotedTweetSnapshot,
} from "./types.js";
import { convertTweetToRecord } from "./graphql-bookmarks.js";

const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";

const X_PUBLIC_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

// TweetDetail query ID — fetches a single tweet with its conversation
const TWEET_DETAIL_QUERY_ID = "xOhkmRac04YFZDOXk7araw";
const TWEET_DETAIL_OPERATION = "TweetDetail";

const TWEET_DETAIL_FEATURES = {
  rweb_tipjar_consumption_enabled: true,
  responsive_web_graphql_exclude_directive_enabled: true,
  verified_phone_label_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  communities_web_enable_tweet_community_results_fetch: true,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  articles_preview_enabled: true,
  responsive_web_edit_tweet_api_enabled: true,
  tweetypie_unmention_optimization_enabled: true,
  responsive_web_uc_gql_enabled: true,
  vibe_api_enabled: true,
  responsive_web_text_conversations_enabled: false,
  freedom_of_speech_not_reach_fetch_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  responsive_web_enhance_cards_enabled: false,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  responsive_web_media_download_video_enabled: false,
};

export interface ThreadResolveOptions {
  csrfToken: string;
  cookieHeader?: string;
  maxDepth?: number;
  delayMs?: number;
  maxThreadCalls?: number;
  onProgress?: (status: {
    tweetId: string;
    depth: number;
    membersFound: number;
  }) => void;
}

export interface ThreadResolveResult {
  thread: ThreadMember[];
  apiCallsUsed: number;
  maxDepthReached: boolean;
}

function buildTweetDetailUrl(tweetId: string): string {
  const variables = JSON.stringify({
    focalTweetId: tweetId,
    with_rux_injections: false,
    rankingMode: "Relevance",
    includePromotedContent: true,
    withCommunity: true,
    withQuickPromoteEligibilityTweetFields: true,
    withBirdwatchNotes: true,
    withVoice: true,
  });
  const params = new URLSearchParams({
    variables,
    features: JSON.stringify(TWEET_DETAIL_FEATURES),
  });
  return `https://x.com/i/api/graphql/${TWEET_DETAIL_QUERY_ID}/${TWEET_DETAIL_OPERATION}?${params}`;
}

function buildHeaders(
  csrfToken: string,
  cookieHeader?: string,
): Record<string, string> {
  return {
    authorization: `Bearer ${X_PUBLIC_BEARER}`,
    "x-csrf-token": csrfToken,
    "x-twitter-auth-type": "OAuth2Session",
    "x-twitter-active-user": "yes",
    "content-type": "application/json",
    "user-agent": CHROME_UA,
    cookie: cookieHeader ?? `ct0=${csrfToken}`,
  };
}

/**
 * Fetch a tweet and its conversation replies via GraphQL TweetDetail.
 * Returns the focal tweet + all conversation entries.
 */
async function fetchTweetDetail(
  tweetId: string,
  csrfToken: string,
  cookieHeader?: string,
): Promise<{ entries: any[]; focalTweet: any | null }> {
  const url = buildTweetDetailUrl(tweetId);
  const headers = buildHeaders(csrfToken, cookieHeader);

  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetch(url, { headers });

    if (response.status === 429) {
      const waitSec = Math.min(15 * Math.pow(2, attempt), 120);
      await new Promise((r) => setTimeout(r, waitSec * 1000));
      continue;
    }

    if (response.status >= 500) {
      await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
      continue;
    }

    if (!response.ok) {
      return { entries: [], focalTweet: null };
    }

    const json = (await response.json()) as any;
    const instructions =
      json?.data?.tweetResult?.result?.timeline_v2?.timeline?.instructions ??
      json?.data?.threaded_conversation_with_injections_v2?.instructions ??
      [];

    const entries: any[] = [];
    let focalTweet: any = null;

    for (const inst of instructions) {
      if (inst.type === "TimelineAddEntries" && Array.isArray(inst.entries)) {
        for (const entry of inst.entries) {
          // Focal tweet entry
          if (entry.entryId?.startsWith("tweet-")) {
            const tweetResult =
              entry?.content?.itemContent?.tweet_results?.result;
            if (tweetResult) {
              const tweet = tweetResult.tweet ?? tweetResult;
              const tId = tweet?.legacy?.id_str ?? tweet?.rest_id;
              if (tId === tweetId) {
                focalTweet = tweetResult;
              }
              entries.push(entry);
            }
          }
          // Conversation thread entries
          if (entry.entryId?.startsWith("conversationthread-")) {
            const items = entry?.content?.items ?? [];
            for (const item of items) {
              const tweetResult =
                item?.item?.itemContent?.tweet_results?.result;
              if (tweetResult) {
                entries.push({
                  ...entry,
                  content: {
                    itemContent: { tweet_results: { result: tweetResult } },
                  },
                });
              }
            }
          }
        }
      }
    }

    return { entries, focalTweet };
  }

  return { entries: [], focalTweet: null };
}

function recordToThreadMember(
  record: BookmarkRecord,
  depth: number,
): ThreadMember {
  return {
    id: record.id,
    tweetId: record.tweetId,
    text: record.text,
    authorHandle: record.authorHandle,
    authorName: record.authorName,
    postedAt: record.postedAt,
    media: record.media,
    links: record.links,
    quotedTweet: record.quotedTweet,
    depth,
  };
}

/**
 * Resolve the author's self-thread starting from a bookmarked tweet.
 * Fetches DOWN through the author's own replies, expanding quoted tweets.
 */
export async function resolveThread(
  bookmark: BookmarkRecord,
  options: ThreadResolveOptions,
): Promise<ThreadResolveResult> {
  const maxDepth = options.maxDepth ?? 20;
  const delayMs = options.delayMs ?? 600;
  const maxCalls = options.maxThreadCalls ?? 200;
  const authorHandle = bookmark.authorHandle;

  if (!authorHandle) {
    return { thread: [], apiCallsUsed: 0, maxDepthReached: false };
  }

  const thread: ThreadMember[] = [];
  let apiCallsUsed = 0;
  let maxDepthReached = false;

  // Fetch the conversation for the bookmarked tweet
  const { entries } = await fetchTweetDetail(
    bookmark.tweetId,
    options.csrfToken,
    options.cookieHeader,
  );
  apiCallsUsed++;

  if (entries.length === 0) {
    return { thread, apiCallsUsed, maxDepthReached };
  }

  const now = new Date().toISOString();

  // Find all replies by the same author
  const authorReplies: BookmarkRecord[] = [];
  for (const entry of entries) {
    const tweetResult = entry?.content?.itemContent?.tweet_results?.result;
    if (!tweetResult) continue;

    const record = convertTweetToRecord(tweetResult, now);
    if (!record) continue;

    // Skip the bookmarked tweet itself
    if (record.id === bookmark.id) continue;

    // Keep only same-author replies
    if (record.authorHandle?.toLowerCase() === authorHandle.toLowerCase()) {
      // Must be a reply to the bookmarked tweet or to another tweet in the thread
      if (
        record.inReplyToStatusId === bookmark.id ||
        record.conversationId === bookmark.conversationId ||
        record.conversationId === bookmark.id
      ) {
        authorReplies.push(record);
      }
    }
  }

  // Sort by tweet ID (chronological for snowflake IDs)
  const safeBigInt = (s: string): bigint => {
    try {
      return BigInt(s);
    } catch {
      return 0n;
    }
  };
  authorReplies.sort((a, b) => {
    const aId = safeBigInt(a.tweetId);
    const bId = safeBigInt(b.tweetId);
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  });

  // Convert to thread members
  for (let i = 0; i < authorReplies.length; i++) {
    if (i >= maxDepth) {
      maxDepthReached = true;
      break;
    }

    const reply = authorReplies[i];
    thread.push(recordToThreadMember(reply, i + 1));

    options.onProgress?.({
      tweetId: reply.id,
      depth: i + 1,
      membersFound: thread.length,
    });
  }

  // Expand quoted tweets from thread members (if not already present)
  for (const member of thread) {
    if (member.quotedTweet) continue; // Already have it

    // Check if the original record had a quotedStatusId but no snapshot
    const originalRecord = authorReplies.find((r) => r.id === member.id);
    if (
      originalRecord?.quotedStatusId &&
      !originalRecord.quotedTweet &&
      apiCallsUsed < maxCalls
    ) {
      // Fetch the quoted tweet
      const { focalTweet } = await fetchTweetDetail(
        originalRecord.quotedStatusId,
        options.csrfToken,
        options.cookieHeader,
      );
      apiCallsUsed++;

      if (focalTweet) {
        const qtRecord = convertTweetToRecord(focalTweet, now);
        if (qtRecord) {
          member.quotedTweet = {
            id: qtRecord.id,
            text: qtRecord.text,
            authorHandle: qtRecord.authorHandle,
            authorName: qtRecord.authorName,
            authorProfileImageUrl: qtRecord.authorProfileImageUrl,
            postedAt: qtRecord.postedAt,
            media: qtRecord.media,
            url: qtRecord.url,
          };
        }
      }

      if (apiCallsUsed < maxCalls) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }

  return { thread, apiCallsUsed, maxDepthReached };
}

/**
 * Resolve threads for multiple bookmarks in batch.
 */
export async function resolveThreadsBatch(
  bookmarks: BookmarkRecord[],
  options: ThreadResolveOptions,
): Promise<Map<string, ThreadResolveResult>> {
  const maxCalls = options.maxThreadCalls ?? 200;
  const delayMs = options.delayMs ?? 600;
  const results = new Map<string, ThreadResolveResult>();
  let totalApiCalls = 0;

  for (const bookmark of bookmarks) {
    if (totalApiCalls >= maxCalls) {
      // Remaining bookmarks get empty threads — will be resolved on next run
      results.set(bookmark.id, {
        thread: [],
        apiCallsUsed: 0,
        maxDepthReached: false,
      });
      continue;
    }

    const result = await resolveThread(bookmark, {
      ...options,
      maxThreadCalls: maxCalls - totalApiCalls,
    });

    results.set(bookmark.id, result);
    totalApiCalls += result.apiCallsUsed;

    if (
      totalApiCalls < maxCalls &&
      bookmarks.indexOf(bookmark) < bookmarks.length - 1
    ) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return results;
}
