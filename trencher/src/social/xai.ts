/**
 * xAI Grok adapter — the social research provider.
 *
 * Uses the agent-tools API (`POST /v1/responses`) with the server-side
 * `x_search` and `web_search` tools, so Grok does the searching on xAI's side
 * and we get a synthesised answer plus citations. Verified request shape:
 * https://docs.x.ai/developers/tools/x-search
 *
 * Two roles:
 *  1. `discoverTrends()` — proposes cultural phrases that are accelerating on X.
 *  2. `grokMeasureTrend()` — fallback social measurement when the X API is not
 *     available. Its numbers are model estimates, so the returned
 *     `source` is prefixed `llm:` and the UI must render that caveat.
 *
 * Without XAI_API_KEY this module reports NOT_CONFIGURED and returns nothing.
 * It never fabricates candidates.
 */

import { z } from 'zod';
import { env } from '../lib/env';
import { fetchJson } from '../lib/http';
import { registerProvider } from '../lib/health';
import { logger } from '../lib/logger';
import { clamp, slugify, unique } from '../lib/util';
import type { CommunityCategory, SocialMeasurement, TrendCandidate } from '../lib/types';
import { COMMUNITY_CATEGORIES } from '../lib/types';

export const XAI = 'xai-grok';
export const XAI_MEASURE_SOURCE = 'llm:grok-x-search';

const log = logger('xai');

export function registerXai(): void {
  registerProvider({
    id: XAI,
    label: 'xAI Grok (X + web search)',
    kind: 'social-research',
    configured: env().XAI_API_KEY !== undefined,
    note: 'Set XAI_API_KEY. Without it there is no trend discovery.',
    docs: 'https://docs.x.ai/developers/tools/x-search',
  });
}

const contentSchema = z
  .object({
    type: z.string(),
    text: z.string().optional(),
    annotations: z
      .array(z.object({ url: z.string().optional() }).passthrough())
      .optional(),
  })
  .passthrough();

const responseSchema = z
  .object({
    status: z.string().optional(),
    output: z
      .array(
        z
          .object({
            type: z.string(),
            content: z.array(contentSchema).optional(),
          })
          .passthrough(),
      )
      .optional(),
    citations: z
      .array(z.union([z.string(), z.object({ url: z.string().optional() }).passthrough()]))
      .optional(),
  })
  .passthrough();

type XaiResponse = z.infer<typeof responseSchema>;

function collectText(res: XaiResponse): string {
  const parts: string[] = [];
  for (const item of res.output ?? []) {
    if (item.type !== 'message') continue;
    for (const part of item.content ?? []) {
      if (part.type === 'output_text' && part.text) parts.push(part.text);
    }
  }
  return parts.join('\n').trim();
}

function collectCitations(res: XaiResponse): string[] {
  const urls: string[] = [];
  for (const c of res.citations ?? []) {
    if (typeof c === 'string') urls.push(c);
    else if (typeof c.url === 'string') urls.push(c.url);
  }
  for (const item of res.output ?? []) {
    for (const part of item.content ?? []) {
      for (const a of part.annotations ?? []) {
        if (typeof a.url === 'string') urls.push(a.url);
      }
    }
  }
  return unique(urls, (u) => u).slice(0, 25);
}

/**
 * Pull the first JSON object out of a model reply. Structured output is
 * requested via `text.format`, but a model that ignores it and wraps the JSON
 * in prose or a code fence should still be usable rather than a hard failure.
 */
function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidates = [fenced?.[1], text].filter((s): s is string => typeof s === 'string');
  for (const raw of candidates) {
    const trimmed = raw.trim();
    const start = trimmed.search(/[[{]/);
    if (start === -1) continue;
    const end = Math.max(trimmed.lastIndexOf('}'), trimmed.lastIndexOf(']'));
    if (end <= start) continue;
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      continue;
    }
  }
  return undefined;
}

interface AskOptions {
  instructions: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
  schemaName: string;
  /** How far back x_search may look. */
  fromDate?: string;
  cacheKey?: string;
  cacheTtlSeconds?: number;
  timeoutMs?: number;
}

async function ask(opts: AskOptions): Promise<{ json: unknown; citations: string[] } | undefined> {
  const e = env();
  if (!e.XAI_API_KEY) return undefined;

  const res = await fetchJson({
    provider: XAI,
    url: `${e.XAI_BASE_URL}/responses`,
    method: 'POST',
    headers: { authorization: `Bearer ${e.XAI_API_KEY}` },
    body: {
      model: e.XAI_MODEL,
      instructions: opts.instructions,
      input: [{ role: 'user', content: opts.prompt }],
      tools: [
        { type: 'x_search', ...(opts.fromDate ? { from_date: opts.fromDate } : {}) },
        { type: 'web_search' },
      ],
      max_turns: 6,
      store: false,
      text: {
        format: {
          type: 'json_schema',
          name: opts.schemaName,
          schema: opts.jsonSchema,
        },
      },
    },
    schema: responseSchema,
    cacheKey: opts.cacheKey,
    cacheTtlSeconds: opts.cacheTtlSeconds ?? 240,
    timeoutMs: opts.timeoutMs ?? 180_000,
    retries: 1,
    label: `${XAI}:responses`,
  });

  if (!res.ok) return undefined;
  const text = collectText(res.data);
  if (text === '') {
    log.warn('grok returned no text output');
    return undefined;
  }
  const json = extractJson(text);
  if (json === undefined) {
    log.warn('grok reply was not parseable JSON', { preview: text.slice(0, 160) });
    return undefined;
  }
  return { json, citations: collectCitations(res.data) };
}

const candidateSchema = z.object({
  phrase: z.string().min(2).max(120),
  description: z.string().default(''),
  origin: z.string().optional(),
  example_usage: z.string().optional(),
  recency: z.string().optional(),
  communities: z.array(z.string()).default([]),
  growth_evidence: z.string().optional(),
  crypto_discussion: z.boolean().optional(),
  token_promotion: z.boolean().optional(),
  aliases: z.array(z.string()).default([]),
  source_urls: z.array(z.string()).default([]),
});

const discoverySchema = z.object({ trends: z.array(candidateSchema).default([]) });

const DISCOVERY_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['trends'],
  properties: {
    trends: {
      type: 'array',
      items: {
        type: 'object',
        required: ['phrase', 'description', 'communities', 'aliases'],
        properties: {
          phrase: { type: 'string', description: 'The exact phrase, meme name or hashtag' },
          description: { type: 'string' },
          origin: { type: 'string' },
          example_usage: { type: 'string' },
          recency: { type: 'string', description: 'How recently it started spreading' },
          communities: { type: 'array', items: { type: 'string' } },
          growth_evidence: { type: 'string' },
          crypto_discussion: { type: 'boolean' },
          token_promotion: { type: 'boolean' },
          aliases: { type: 'array', items: { type: 'string' } },
          source_urls: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

const DISCOVERY_INSTRUCTIONS = [
  'You are a cultural trend scout for a meme-coin discovery desk.',
  'Your job is to find phrases, jokes, characters, clips or hashtags that are accelerating',
  'on X right now among NON-crypto audiences, before crypto traders tokenize them.',
  'Rules:',
  '- Use the X search tool. Base every item on posts you actually found.',
  '- Prefer trends that started spreading in the last 24 hours.',
  '- Strongly prefer trends with little or no crypto discussion yet.',
  '- Exclude anything that is already a well known traded token.',
  '- Exclude generic evergreen slang with no recent inflection.',
  '- If you cannot verify a trend from real posts, omit it. Never invent one.',
  'Return only the JSON object described by the schema.',
].join(' ');

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

export interface DiscoverOptions {
  limit?: number;
  /** Extra steer, e.g. "focus on gaming clips". */
  focus?: string;
}

/** Ask Grok for fresh cultural trends. Returns [] when unconfigured or failing. */
export async function discoverTrends(opts: DiscoverOptions = {}): Promise<TrendCandidate[]> {
  const limit = clamp(opts.limit ?? 12, 1, 30);
  const bucket = Math.floor(Date.now() / (5 * 60_000));
  const answer = await ask({
    instructions: DISCOVERY_INSTRUCTIONS,
    prompt: [
      `Find up to ${limit} cultural trends currently accelerating on X.`,
      opts.focus ? `Focus: ${opts.focus}.` : '',
      'For each one, report which communities are carrying it, evidence of growth,',
      'whether crypto accounts have noticed it yet, and links to representative posts.',
    ]
      .filter(Boolean)
      .join(' '),
    jsonSchema: DISCOVERY_JSON_SCHEMA,
    schemaName: 'trend_candidates',
    fromDate: isoDaysAgo(2),
    cacheKey: `xai:discover:${limit}:${opts.focus ?? ''}:${bucket}`,
    cacheTtlSeconds: 300,
  });
  if (!answer) return [];

  const parsed = discoverySchema.safeParse(answer.json);
  if (!parsed.success) {
    log.warn('discovery payload did not match schema', {
      issue: parsed.error.issues[0]?.message,
    });
    return [];
  }

  const now = Date.now();
  const out: TrendCandidate[] = [];
  for (const row of parsed.data.trends) {
    const phrase = row.phrase.trim();
    const slug = slugify(phrase);
    if (slug === '') continue;
    out.push({
      slug,
      phrase,
      description: row.description.trim(),
      origin: row.origin?.trim() || undefined,
      exampleUsage: row.example_usage?.trim() || undefined,
      recency: row.recency?.trim() || undefined,
      communities: unique(
        row.communities.map((c) => c.trim().toLowerCase()).filter(Boolean),
        (c) => c,
      ).slice(0, 8),
      growthEvidence: row.growth_evidence?.trim() || undefined,
      cryptoDiscussionClaim: row.crypto_discussion,
      tokenPromotionClaim: row.token_promotion,
      aliases: unique(
        [phrase, ...row.aliases].map((a) => a.trim()).filter((a) => a.length > 1),
        (a) => a.toLowerCase(),
      ).slice(0, 10),
      researcher: XAI,
      citations: unique([...row.source_urls, ...answer.citations], (u) => u).slice(0, 12),
      discoveredAt: now,
    });
  }
  return unique(out, (c) => c.slug).slice(0, limit);
}

const measureSchema = z.object({
  posts: z.number().nonnegative(),
  unique_authors: z.number().nonnegative(),
  engagement: z.number().nonnegative(),
  crypto_posts: z.number().nonnegative(),
  crypto_authors: z.number().nonnegative().default(0),
  community_counts: z.record(z.string(), z.number()).default({}),
  first_post_iso: z.string().optional(),
  last_post_iso: z.string().optional(),
});

const MEASURE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  required: ['posts', 'unique_authors', 'engagement', 'crypto_posts', 'community_counts'],
  properties: {
    posts: { type: 'number' },
    unique_authors: { type: 'number' },
    engagement: { type: 'number', description: 'likes + reposts + replies across matched posts' },
    crypto_posts: { type: 'number' },
    crypto_authors: { type: 'number' },
    community_counts: {
      type: 'object',
      description: `post counts per community, keys from: ${COMMUNITY_CATEGORIES.join(', ')}`,
      additionalProperties: { type: 'number' },
    },
    first_post_iso: { type: 'string' },
    last_post_iso: { type: 'string' },
  },
};

/**
 * Fallback measurement. Model-estimated counts, hence `source` is `llm:`-prefixed.
 * `window` is fixed at 6h so successive samples are comparable.
 */
export async function grokMeasureTrend(
  candidate: Pick<TrendCandidate, 'slug' | 'phrase' | 'aliases'>,
): Promise<SocialMeasurement | undefined> {
  const terms = unique([candidate.phrase, ...candidate.aliases], (t) => t.toLowerCase()).slice(0, 6);
  const bucket = Math.floor(Date.now() / (2 * 60_000));
  const answer = await ask({
    instructions: [
      'You measure how loud a phrase is on X. Use the X search tool and count what you find.',
      'Report integers only, for the last 6 hours. If you cannot find posts, report zeros.',
      'Do not extrapolate beyond what the search returned. Return only the JSON object.',
    ].join(' '),
    prompt: [
      `Measure X activity in the last 6 hours for: ${terms.map((t) => `"${t}"`).join(', ')}.`,
      'Report total matching posts, distinct authors, total engagement,',
      'how many posts are crypto/token promotion, how many distinct crypto-native authors,',
      'and a breakdown of posts per community category.',
    ].join(' '),
    jsonSchema: MEASURE_JSON_SCHEMA,
    schemaName: 'social_measurement',
    fromDate: isoDaysAgo(1),
    cacheKey: `xai:measure:${candidate.slug}:${bucket}`,
    cacheTtlSeconds: 120,
  });
  if (!answer) return undefined;

  const parsed = measureSchema.safeParse(answer.json);
  if (!parsed.success) return undefined;
  const d = parsed.data;

  const communityCounts: Partial<Record<CommunityCategory, number>> = {};
  for (const [key, value] of Object.entries(d.community_counts)) {
    const match = COMMUNITY_CATEGORIES.find((c) => c === key.trim().toLowerCase());
    if (match && Number.isFinite(value) && value > 0) {
      communityCounts[match] = (communityCounts[match] ?? 0) + Math.round(value);
    }
  }

  const posts = Math.round(d.posts);
  const cryptoPosts = Math.min(posts, Math.round(d.crypto_posts));
  const firstPostAt = d.first_post_iso ? Date.parse(d.first_post_iso) : undefined;
  const lastPostAt = d.last_post_iso ? Date.parse(d.last_post_iso) : undefined;

  return {
    window: '6h',
    posts,
    uniqueAuthors: Math.round(d.unique_authors),
    engagement: Math.round(d.engagement),
    cryptoPosts,
    organicPosts: posts - cryptoPosts,
    cryptoAuthors: Math.round(d.crypto_authors),
    communityCounts,
    firstPostAt: Number.isFinite(firstPostAt) ? firstPostAt : undefined,
    lastPostAt: Number.isFinite(lastPostAt) ? lastPostAt : undefined,
    measuredAt: Date.now(),
    source: XAI_MEASURE_SOURCE,
  };
}
