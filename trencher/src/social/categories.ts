/**
 * Lexical classifier for social posts.
 *
 * Two jobs, both deliberately cheap and deterministic (no LLM call per post):
 *  1. Which community category does a post read as? Feeds the spread score.
 *  2. Is the post culture, or is it someone shilling a ticker? Feeds the
 *     organicity and crypto-awareness components.
 *
 * This is a heuristic and is labelled as such in the UI. It never invents a
 * category: a post that matches nothing is counted as `memes` only when the
 * trend itself is meme-shaped, otherwise it stays unclassified.
 */

import { COMMUNITY_CATEGORIES, type CommunityCategory } from '../lib/types';

const KEYWORDS: Record<CommunityCategory, string[]> = {
  memes: ['meme', 'lmao', 'lmfao', 'brainrot', 'copypasta', 'shitpost', 'based', 'npc', 'rizz'],
  gaming: ['game', 'gaming', 'gamer', 'twitch', 'speedrun', 'fortnite', 'minecraft', 'roblox', 'valorant', 'steam', 'fps', 'mmo', 'esports'],
  sports: ['nba', 'nfl', 'fifa', 'soccer', 'football', 'basketball', 'ufc', 'f1', 'cricket', 'match', 'playoff', 'goal', 'touchdown'],
  entertainment: ['movie', 'film', 'netflix', 'season', 'episode', 'trailer', 'series', 'anime', 'oscar', 'celebrity', 'tv'],
  music: ['song', 'album', 'spotify', 'rapper', 'concert', 'tour', 'single', 'remix', 'beat', 'lyrics', 'playlist'],
  creators: ['youtuber', 'streamer', 'tiktok', 'creator', 'vlog', 'podcast', 'influencer', 'subscribe', 'collab'],
  finance: ['stock', 'stocks', 'market', 'earnings', 'fed', 'inflation', 'nasdaq', 'sp500', 'bond', 'yield', 'recession'],
  tech: ['ai', 'llm', 'gpu', 'startup', 'saas', 'api', 'openai', 'code', 'developer', 'iphone', 'android', 'model'],
  news: ['breaking', 'report', 'election', 'court', 'president', 'minister', 'protest', 'police', 'lawsuit', 'senate'],
  lifestyle: ['food', 'recipe', 'gym', 'fashion', 'travel', 'coffee', 'fit', 'outfit', 'dating', 'skincare'],
  regional: ['brasil', 'brazil', 'indonesia', 'nigeria', 'india', 'japan', 'korea', 'turkiye', 'mexico', 'philippines', 'vietnam'],
  crypto: ['crypto', 'token', 'coin', 'onchain', 'solana', 'ethereum', 'base', 'pumpfun', 'pump.fun', 'dex', 'liquidity', 'mint', 'airdrop', 'presale', 'degen', 'ape', 'moon', 'wagmi', 'hodl', 'rug'],
};

/** Words that mark a post as token promotion rather than organic culture. */
const PROMO = [
  'ca:',
  'contract address',
  '$sol',
  'dexscreener',
  'dextools',
  'pump.fun',
  'pumpfun',
  'presale',
  'stealth launch',
  'fair launch',
  'lp burned',
  'lp locked',
  'ape in',
  'send it',
  '100x',
  '1000x',
  'next 100x',
  'buy now',
  'dont miss',
  "don't miss",
  'early gem',
  'low mcap',
  'low cap',
  'to the moon',
  'chart',
  'mcap',
];

/** Base58 (Solana) or 0x (EVM) address embedded in a post body. */
const ADDRESS_IN_TEXT = /\b(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\b/;
const CASHTAG = /\$[A-Za-z][A-Za-z0-9]{1,14}\b/;

function normalize(text: string): string {
  return text.toLowerCase();
}

/** Every category a post plausibly belongs to. Empty when nothing matches. */
export function categorizePost(text: string): CommunityCategory[] {
  const t = normalize(text);
  const hits: CommunityCategory[] = [];
  for (const category of COMMUNITY_CATEGORIES) {
    const words = KEYWORDS[category];
    if (words.some((w) => t.includes(w))) hits.push(category);
  }
  return hits;
}

/**
 * True when a post looks like token promotion. A cashtag alone is not enough
 * (people say `$TSLA` in normal conversation); a cashtag plus a promo phrase,
 * or a raw contract address, is.
 */
export function isTokenPromotion(text: string): boolean {
  const t = normalize(text);
  if (ADDRESS_IN_TEXT.test(text)) return true;
  const promoHits = PROMO.filter((p) => t.includes(p)).length;
  if (promoHits >= 2) return true;
  return promoHits >= 1 && CASHTAG.test(text);
}

/** True when a post discusses crypto at all, promotional or not. */
export function mentionsCrypto(text: string): boolean {
  const t = normalize(text);
  if (isTokenPromotion(text)) return true;
  return KEYWORDS.crypto.some((w) => t.includes(w));
}

export interface PostBreakdown {
  posts: number;
  cryptoPosts: number;
  organicPosts: number;
  communityCounts: Partial<Record<CommunityCategory, number>>;
}

/** Aggregate a batch of post bodies into the counters `SocialMeasurement` wants. */
export function summarizePosts(texts: string[]): PostBreakdown {
  const communityCounts: Partial<Record<CommunityCategory, number>> = {};
  let cryptoPosts = 0;
  for (const text of texts) {
    if (mentionsCrypto(text)) cryptoPosts += 1;
    for (const category of categorizePost(text)) {
      communityCounts[category] = (communityCounts[category] ?? 0) + 1;
    }
  }
  return {
    posts: texts.length,
    cryptoPosts,
    organicPosts: texts.length - cryptoPosts,
    communityCounts,
  };
}

/**
 * Community spread: how many distinct non-crypto categories carry meaningful
 * share of the conversation. A trend living in one niche scores low even if it
 * is loud, because it has not crossed over yet.
 */
export function communitySpreadScore(
  counts: Partial<Record<CommunityCategory, number>>,
): number {
  const entries = Object.entries(counts).filter(([k]) => k !== 'crypto') as [
    CommunityCategory,
    number,
  ][];
  const total = entries.reduce((a, [, v]) => a + v, 0);
  if (total <= 0) return 0;
  // Shannon evenness over the non-crypto categories, scaled by how many
  // categories are represented at all.
  const shares = entries.map(([, v]) => v / total).filter((s) => s > 0);
  const entropy = -shares.reduce((a, s) => a + s * Math.log(s), 0);
  const maxEntropy = Math.log(Math.max(2, shares.length));
  const evenness = maxEntropy > 0 ? entropy / maxEntropy : 0;
  const breadth = Math.min(1, shares.length / 4);
  return Math.round(Math.min(100, evenness * 55 + breadth * 45));
}
