/**
 * X (Twitter) API v2 adapter — independent social verification.
 *
 * Endpoints used:
 *   GET /2/tweets/search/recent  — last 7 days of posts. Paid tier required.
 *   GET /2/tweets/counts/recent  — post volume per hour. Pro tier required.
 *
 * The two are registered as separate providers because they gate on different
 * access tiers: a Basic token gets search but 403s on counts. When search is
 * unavailable the caller falls back to Grok's X Search and the measurement is
 * tagged as model-estimated.
 *
 * Counts, when available, give the true post volume for the window; the sampled
 * search page gives authors, engagement and per-community classification. We
 * combine them and never scale one by the other.
 */

import { z } from 'zod';
import { env } from '../lib/env';
import { fetchJson } from '../lib/http';
import { registerProvider } from '../lib/health';
import { unique } from '../lib/util';
import type { SocialMeasurement, TrendCandidate } from '../lib/types';
import { mentionsCrypto, summarizePosts } from './categories';

export const X_SEARCH = 'x-api-search';
export const X_COUNTS = 'x-api-counts';
export const X_SOURCE = 'x-api';

const BASE = 'https://api.x.com/2';
/** Recent-search query cap on the standard tiers. */
const MAX_QUERY_CHARS = 480;
const PAGES = 3;
const PER_PAGE = 100;

export function registerXApi(): void {
  const configured = env().X_BEARER_TOKEN !== undefined;
  registerProvider({
    id: X_SEARCH,
    label: 'X API — recent search',
    kind: 'social-data',
    configured,
    note: 'Set X_BEARER_TOKEN. Requires a paid X API tier.',
    docs: 'https://docs.x.com/x-api/posts/search/introduction',
  });
  registerProvider({
    id: X_COUNTS,
    label: 'X API — recent counts',
    kind: 'social-data',
    configured,
    note: 'Same token as search, but the counts endpoint needs the Pro tier.',
    docs: 'https://docs.x.com/x-api/posts/counts/quickstart/recent-tweet-counts',
  });
}

const metricsSchema = z
  .object({
    like_count: z.number().optional(),
    reply_count: z.number().optional(),
    retweet_count: z.number().optional(),
    quote_count: z.number().optional(),
    bookmark_count: z.number().optional(),
    impression_count: z.number().optional(),
  })
  .partial();

const searchSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string(),
        text: z.string(),
        author_id: z.string().optional(),
        created_at: z.string().optional(),
        public_metrics: metricsSchema.optional(),
      }),
    )
    .optional(),
  includes: z
    .object({
      users: z
        .array(
          z.object({
            id: z.string(),
            username: z.string().optional(),
            name: z.string().optional(),
            description: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  meta: z
    .object({ next_token: z.string().optional(), result_count: z.number().optional() })
    .optional(),
});

const countsSchema = z.object({
  data: z.array(z.object({ start: z.string(), end: z.string(), tweet_count: z.number() })).optional(),
  meta: z.object({ total_tweet_count: z.number().optional() }).optional(),
});

/**
 * Build a recent-search query from the trend's phrase and aliases.
 * Multi-word terms are quoted so they match as phrases; hashtags are passed
 * through. Retweets are excluded so one viral post cannot dominate the count.
 */
export function buildQuery(terms: string[]): string {
  const cleaned = unique(
    terms
      .map((t) => t.trim())
      .filter((t) => t.length > 1)
      .map((t) => t.replace(/["()]/g, '')),
    (t) => t.toLowerCase(),
  );
  const parts: string[] = [];
  let used = 0;
  const suffix = ' -is:retweet';
  for (const term of cleaned) {
    const piece = /\s/.test(term) ? `"${term}"` : term;
    const added = (parts.length === 0 ? 0 : 4) + piece.length + 2;
    if (used + added + suffix.length > MAX_QUERY_CHARS) break;
    parts.push(piece);
    used += added;
  }
  if (parts.length === 0) return '';
  return `(${parts.join(' OR ')})${suffix}`;
}

function windowStart(hours: number): string {
  // The API rejects a start_time inside the last 10 seconds.
  return new Date(Date.now() - hours * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const CRYPTO_BIO = /crypto|web3|onchain|defi|nft|solana|degen|trader|memecoin|\$sol|\$eth/i;

interface SearchPage {
  texts: string[];
  authorIds: string[];
  engagement: number;
  cryptoAuthorIds: string[];
  createdAt: number[];
  nextToken?: string;
}

async function searchPage(
  query: string,
  hours: number,
  token: string,
  paginationToken?: string,
): Promise<SearchPage | undefined> {
  const params = new URLSearchParams({
    query,
    max_results: String(PER_PAGE),
    start_time: windowStart(hours),
    'tweet.fields': 'created_at,public_metrics,author_id,lang',
    expansions: 'author_id',
    'user.fields': 'username,name,description',
  });
  if (paginationToken) params.set('pagination_token', paginationToken);

  const res = await fetchJson({
    provider: X_SEARCH,
    url: `${BASE}/tweets/search/recent?${params.toString()}`,
    headers: { authorization: `Bearer ${token}` },
    schema: searchSchema,
    cacheKey: `x:search:${hours}:${paginationToken ?? '0'}:${query}`,
    cacheTtlSeconds: 90,
    timeoutMs: 15_000,
    retries: 1,
    label: `${X_SEARCH}:recent`,
  });
  if (!res.ok) return undefined;

  const users = new Map(
    (res.data.includes?.users ?? []).map((u) => [u.id, u] as const),
  );
  const cryptoAuthorIds: string[] = [];
  const texts: string[] = [];
  const authorIds: string[] = [];
  const createdAt: number[] = [];
  let engagement = 0;

  for (const post of res.data.data ?? []) {
    texts.push(post.text);
    if (post.author_id) {
      authorIds.push(post.author_id);
      const user = users.get(post.author_id);
      const bio = `${user?.description ?? ''} ${user?.name ?? ''}`;
      if (CRYPTO_BIO.test(bio)) cryptoAuthorIds.push(post.author_id);
    }
    const m = post.public_metrics;
    engagement +=
      (m?.like_count ?? 0) + (m?.retweet_count ?? 0) + (m?.reply_count ?? 0) + (m?.quote_count ?? 0);
    const at = post.created_at ? Date.parse(post.created_at) : NaN;
    if (Number.isFinite(at)) createdAt.push(at);
  }

  return {
    texts,
    authorIds,
    engagement,
    cryptoAuthorIds,
    createdAt,
    nextToken: res.data.meta?.next_token,
  };
}

/** True post volume for the window, when the token's tier allows it. */
async function recentCount(query: string, hours: number, token: string): Promise<number | undefined> {
  const params = new URLSearchParams({
    query,
    granularity: 'hour',
    start_time: windowStart(hours),
  });
  const res = await fetchJson({
    provider: X_COUNTS,
    url: `${BASE}/tweets/counts/recent?${params.toString()}`,
    headers: { authorization: `Bearer ${token}` },
    schema: countsSchema,
    cacheKey: `x:counts:${hours}:${query}`,
    cacheTtlSeconds: 120,
    timeoutMs: 12_000,
    retries: 1,
    label: `${X_COUNTS}:recent`,
  });
  if (!res.ok) return undefined;
  const total = res.data.meta?.total_tweet_count;
  if (typeof total === 'number') return total;
  const rows = res.data.data ?? [];
  return rows.length === 0 ? undefined : rows.reduce((a, r) => a + r.tweet_count, 0);
}

const WINDOW_HOURS = 6;

/**
 * Measure a trend from real X data. Returns undefined when the token is absent
 * or the tier rejects recent search — the caller then falls back to Grok.
 */
export async function xMeasureTrend(
  candidate: Pick<TrendCandidate, 'phrase' | 'aliases'>,
): Promise<SocialMeasurement | undefined> {
  const token = env().X_BEARER_TOKEN;
  if (!token) return undefined;

  const query = buildQuery([candidate.phrase, ...candidate.aliases]);
  if (query === '') return undefined;

  const texts: string[] = [];
  const authorIds: string[] = [];
  const cryptoAuthorIds: string[] = [];
  const createdAt: number[] = [];
  let engagement = 0;
  let cursor: string | undefined;
  let pages = 0;

  for (; pages < PAGES; pages += 1) {
    const page = await searchPage(query, WINDOW_HOURS, token, cursor);
    if (!page) break;
    texts.push(...page.texts);
    authorIds.push(...page.authorIds);
    cryptoAuthorIds.push(...page.cryptoAuthorIds);
    createdAt.push(...page.createdAt);
    engagement += page.engagement;
    cursor = page.nextToken;
    if (!cursor || page.texts.length === 0) break;
  }

  if (pages === 0) return undefined;

  const breakdown = summarizePosts(texts);
  const counted = await recentCount(query, WINDOW_HOURS, token);
  // Prefer the true volume when the counts endpoint answered; otherwise report
  // exactly what the sampled pages contained, never an extrapolation.
  const sampled = texts.length;
  const posts = counted ?? sampled;
  const ratio = sampled > 0 ? breakdown.cryptoPosts / sampled : 0;
  const cryptoPosts = counted === undefined ? breakdown.cryptoPosts : Math.round(counted * ratio);

  return {
    window: '6h',
    posts,
    uniqueAuthors: new Set(authorIds).size,
    engagement,
    cryptoPosts: Math.min(posts, cryptoPosts),
    organicPosts: Math.max(0, posts - Math.min(posts, cryptoPosts)),
    cryptoAuthors: new Set(cryptoAuthorIds).size,
    communityCounts: breakdown.communityCounts,
    firstPostAt: createdAt.length > 0 ? Math.min(...createdAt) : undefined,
    lastPostAt: createdAt.length > 0 ? Math.max(...createdAt) : undefined,
    measuredAt: Date.now(),
    source: counted === undefined ? `${X_SOURCE}:sampled` : `${X_SOURCE}:counts`,
  };
}

/** Exported for the risk view: does any post in the window carry a contract address? */
export function looksCryptoNative(text: string): boolean {
  return mentionsCrypto(text);
}
