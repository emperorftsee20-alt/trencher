import { describe, expect, it } from 'vitest';
import {
  categorizePost,
  communitySpreadScore,
  isTokenPromotion,
  mentionsCrypto,
  summarizePosts,
} from './categories';

describe('categorizePost', () => {
  it('assigns every plausible category, not just one', () => {
    const hits = categorizePost('this speedrun clip is a whole meme lmao');
    expect(hits).toContain('gaming');
    expect(hits).toContain('memes');
  });

  it('returns nothing for a post with no recognisable topic', () => {
    expect(categorizePost('walked past a very tall door today')).toEqual([]);
  });
});

describe('isTokenPromotion', () => {
  it('treats a raw contract address as promotion on its own', () => {
    expect(isTokenPromotion('ticker soon 0x1234567890abcdef1234567890abcdef12345678')).toBe(true);
    expect(isTokenPromotion('mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe(true);
  });

  it('needs a promo phrase alongside a cashtag', () => {
    // A cashtag alone is ordinary conversation — people discuss $TSLA all day.
    expect(isTokenPromotion('holding $TSLA through earnings')).toBe(false);
    expect(isTokenPromotion('$MOODENG low mcap early gem')).toBe(true);
  });

  it('accepts two promo phrases with no cashtag at all', () => {
    expect(isTokenPromotion('lp burned, stealth launch in 5 minutes')).toBe(true);
  });

  it('does not fire on a single promo phrase without a cashtag', () => {
    expect(isTokenPromotion('the chart on this movie is wild')).toBe(false);
  });
});

describe('mentionsCrypto', () => {
  it('counts non-promotional crypto talk', () => {
    expect(mentionsCrypto('someone will tokenize this on solana within a day')).toBe(true);
  });

  it('leaves pure culture alone', () => {
    expect(mentionsCrypto('the hippo is genuinely adorable')).toBe(false);
  });
});

describe('summarizePosts', () => {
  it('splits organic from crypto and tallies categories', () => {
    const breakdown = summarizePosts([
      'the hippo bit the vet lmao',
      'someone already made a coin for this on solana',
      'this is on every tiktok feed now',
    ]);
    expect(breakdown.posts).toBe(3);
    expect(breakdown.cryptoPosts).toBe(1);
    expect(breakdown.organicPosts).toBe(2);
    expect(breakdown.communityCounts.memes).toBe(1);
    expect(breakdown.communityCounts.creators).toBe(1);
  });

  it('reports an empty batch as empty rather than failing', () => {
    expect(summarizePosts([])).toEqual({
      posts: 0,
      cryptoPosts: 0,
      organicPosts: 0,
      communityCounts: {},
    });
  });
});

describe('communitySpreadScore', () => {
  it('is zero without any non-crypto category', () => {
    expect(communitySpreadScore({})).toBe(0);
    // Crypto-only conversation is the opposite of crossover.
    expect(communitySpreadScore({ crypto: 500 })).toBe(0);
  });

  it('rewards breadth over volume', () => {
    const oneNiche = communitySpreadScore({ gaming: 1_000 });
    const fourCommunities = communitySpreadScore({
      gaming: 25,
      music: 25,
      sports: 25,
      memes: 25,
    });
    expect(fourCommunities).toBeGreaterThan(oneNiche);
    expect(fourCommunities).toBeLessThanOrEqual(100);
  });

  it('penalises a lopsided split against an even one', () => {
    const even = communitySpreadScore({ gaming: 50, music: 50 });
    const lopsided = communitySpreadScore({ gaming: 99, music: 1 });
    expect(even).toBeGreaterThan(lopsided);
  });

  it('ignores crypto share when measuring spread', () => {
    const withCrypto = communitySpreadScore({ gaming: 50, music: 50, crypto: 900 });
    const withoutCrypto = communitySpreadScore({ gaming: 50, music: 50 });
    expect(withCrypto).toBe(withoutCrypto);
  });
});
