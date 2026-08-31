import { describe, expect, it } from 'vitest';
import type { SocialMeasurement, TokenMatch } from '../lib/types';
import {
  ACTIONABLE_STAGES,
  STAGE_ORDER,
  STAGE_THRESHOLDS,
  classifyStage,
  stageIndex,
} from './stage';

function measurement(overrides: Partial<SocialMeasurement> = {}): SocialMeasurement {
  return {
    window: '1h',
    posts: 100,
    uniqueAuthors: 60,
    engagement: 2_000,
    cryptoPosts: 0,
    organicPosts: 100,
    cryptoAuthors: 0,
    communityCounts: { memes: 100 },
    measuredAt: 1_700_000_000_000,
    source: 'xapi',
    ...overrides,
  };
}

function match(overrides: Partial<TokenMatch> = {}): TokenMatch {
  return {
    token: { chain: 'solana', address: 'MoOdEnG', symbol: 'MOODENG', name: 'Moo Deng' },
    markets: [],
    confidence: 0.9,
    reasons: [],
    totalLiquidityUsd: 0,
    totalVolume1h: 0,
    totalVolume24h: 0,
    buys1h: 0,
    sells1h: 0,
    dexCount: 1,
    ...overrides,
  };
}

const tradeable = match({
  totalLiquidityUsd: STAGE_THRESHOLDS.tradingLiquidityUsd + 1,
  totalVolume1h: STAGE_THRESHOLDS.tradingVolume1h + 1,
});

describe('classifyStage', () => {
  it('stays in DISCOVERY with nothing measured — it does not guess forward', () => {
    expect(classifyStage({ tokens: [] })).toBe('DISCOVERY');
  });

  it('stays in DISCOVERY while the conversation is too small', () => {
    expect(
      classifyStage({ measurement: measurement({ posts: STAGE_THRESHOLDS.emergingPosts - 1 }), tokens: [] }),
    ).toBe('DISCOVERY');
  });

  it('reaches EMERGING on post volume alone', () => {
    expect(
      classifyStage({ measurement: measurement({ posts: STAGE_THRESHOLDS.emergingPosts }), tokens: [] }),
    ).toBe('EMERGING');
  });

  it('flags CRYPTO_ENTERING once crypto takes a share of the conversation', () => {
    expect(
      classifyStage({ measurement: measurement({ posts: 100, cryptoPosts: 10 }), tokens: [] }),
    ).toBe('CRYPTO_ENTERING');
  });

  it('flags CRYPTO_ENTERING from a single crypto-native author, before any promo post', () => {
    expect(
      classifyStage({ measurement: measurement({ posts: 30, cryptoAuthors: 1 }), tokens: [] }),
    ).toBe('CRYPTO_ENTERING');
    expect(
      classifyStage({
        measurement: measurement({ posts: 30, communityCounts: { memes: 29, crypto: 1 } }),
        tokens: [],
      }),
    ).toBe('CRYPTO_ENTERING');
  });

  it('is TOKENIZED while the token exists but is not really tradeable', () => {
    const shell = match({ totalLiquidityUsd: 500, totalVolume1h: 10 });
    expect(classifyStage({ measurement: measurement(), tokens: [shell] })).toBe('TOKENIZED');
  });

  it('needs both liquidity and volume before calling it TRADING', () => {
    const deepButQuiet = match({
      totalLiquidityUsd: STAGE_THRESHOLDS.tradingLiquidityUsd * 10,
      totalVolume1h: 0,
    });
    expect(classifyStage({ measurement: measurement(), tokens: [deepButQuiet] })).toBe('TOKENIZED');
    expect(classifyStage({ measurement: measurement(), tokens: [tradeable] })).toBe('TRADING');
  });

  it('is SATURATED once the token count says the trade is crowded', () => {
    const tokens = Array.from({ length: STAGE_THRESHOLDS.saturatedTokenCount }, () => match());
    expect(classifyStage({ measurement: measurement(), tokens })).toBe('SATURATED');
  });

  it('is SATURATED when crypto dominates a tradeable meme', () => {
    expect(
      classifyStage({
        measurement: measurement({ posts: 100, cryptoPosts: 80 }),
        tokens: [tradeable],
      }),
    ).toBe('SATURATED');
  });

  it('does not saturate on crypto share alone when nothing is tradeable', () => {
    expect(
      classifyStage({ measurement: measurement({ posts: 100, cryptoPosts: 80 }), tokens: [] }),
    ).toBe('CRYPTO_ENTERING');
  });
});

describe('stageIndex', () => {
  it('orders the rail from discovery to saturation', () => {
    expect(stageIndex('DISCOVERY')).toBe(0);
    expect(stageIndex('SATURATED')).toBe(STAGE_ORDER.length - 1);
    expect(stageIndex('EMERGING')).toBeLessThan(stageIndex('TRADING'));
  });
});

describe('ACTIONABLE_STAGES', () => {
  it('excludes the stages that are too early to verify and too late to enter', () => {
    expect(ACTIONABLE_STAGES).not.toContain('DISCOVERY');
    expect(ACTIONABLE_STAGES).not.toContain('SATURATED');
    expect(ACTIONABLE_STAGES).toContain('EMERGING');
  });
});
