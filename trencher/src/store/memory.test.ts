import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EvaluatedTrend, SocialMeasurement, TrendCandidate } from '../lib/types';
import { resetEnvCache } from '../lib/env';
import {
  getTrend,
  listEvents,
  listTrends,
  marketGrowth,
  markTokenized,
  markVolumeSpike,
  measurementPair,
  pruneTrends,
  pushEvent,
  recordEvaluation,
  recordMarketSample,
  recordMeasurement,
  resetStore,
  trendCount,
  upsertCandidate,
  type TrendRecord,
} from './memory';

function candidate(overrides: Partial<TrendCandidate> = {}): TrendCandidate {
  return {
    slug: 'moo-deng',
    phrase: 'Moo Deng',
    description: 'Baby hippo',
    communities: ['memes'],
    aliases: ['moodeng'],
    researcher: 'grok',
    citations: ['https://x.com/a/1'],
    discoveredAt: 1_700_000_000_000,
    ...overrides,
  };
}

function measurement(overrides: Partial<SocialMeasurement> = {}): SocialMeasurement {
  return {
    window: '1h',
    posts: 100,
    uniqueAuthors: 50,
    engagement: 1_000,
    cryptoPosts: 0,
    organicPosts: 100,
    cryptoAuthors: 0,
    communityCounts: { memes: 100 },
    measuredAt: 1_700_000_010_000,
    source: 'xapi',
    ...overrides,
  };
}

function record(slug: string): TrendRecord {
  const found = getTrend(slug);
  if (!found) throw new Error(`missing record ${slug}`);
  return found;
}

beforeEach(() => {
  resetStore();
});

afterEach(() => {
  resetStore();
  delete process.env.MAX_ACTIVE_TRENDS;
  resetEnvCache();
});

describe('upsertCandidate', () => {
  it('keeps the original detection time on a later sighting', () => {
    upsertCandidate(candidate());
    upsertCandidate(candidate({ discoveredAt: 1_800_000_000_000, description: 'Hippo, now viral' }));
    expect(trendCount()).toBe(1);
    expect(record('moo-deng').candidate.discoveredAt).toBe(1_700_000_000_000);
    expect(record('moo-deng').candidate.description).toBe('Hippo, now viral');
  });

  it('unions aliases and citations rather than replacing them', () => {
    upsertCandidate(candidate());
    upsertCandidate(candidate({ aliases: ['moodeng', 'hippo'], citations: ['https://x.com/b/2'] }));
    expect(record('moo-deng').candidate.aliases).toEqual(['moodeng', 'hippo']);
    expect(record('moo-deng').candidate.citations).toEqual([
      'https://x.com/b/2',
      'https://x.com/a/1',
    ]);
  });

  it('starts the timeline at first detection', () => {
    upsertCandidate(candidate());
    expect(record('moo-deng').timeline.trendDetectedAt).toBe(1_700_000_000_000);
  });
});

describe('recordMeasurement', () => {
  it('ignores a measurement for an unknown trend instead of creating one', () => {
    recordMeasurement('ghost', measurement());
    expect(trendCount()).toBe(0);
  });

  it('stamps the first social signal from the oldest matched post', () => {
    upsertCandidate(candidate());
    recordMeasurement('moo-deng', measurement({ firstPostAt: 1_699_999_000_000 }));
    expect(record('moo-deng').timeline.firstSocialSignalAt).toBe(1_699_999_000_000);
  });

  it('does not claim a social signal from an empty measurement', () => {
    upsertCandidate(candidate());
    recordMeasurement('moo-deng', measurement({ posts: 0 }));
    expect(record('moo-deng').timeline.firstSocialSignalAt).toBeUndefined();
  });

  it('records the social-to-crypto lag on the first crypto post', () => {
    upsertCandidate(candidate());
    recordMeasurement('moo-deng', measurement({ measuredAt: 1_000, firstPostAt: 1_000 }));
    recordMeasurement('moo-deng', measurement({ measuredAt: 61_000, cryptoPosts: 3 }));
    const timeline = record('moo-deng').timeline;
    expect(timeline.firstCryptoSignalAt).toBe(61_000);
    expect(timeline.socialToCryptoLagMs).toBe(60_000);
  });

  it('keeps the first crypto timestamp when crypto keeps posting', () => {
    upsertCandidate(candidate());
    recordMeasurement('moo-deng', measurement({ measuredAt: 1_000, cryptoAuthors: 1 }));
    recordMeasurement('moo-deng', measurement({ measuredAt: 2_000, cryptoPosts: 90 }));
    expect(record('moo-deng').timeline.firstCryptoSignalAt).toBe(1_000);
  });

  it('caps measurement history and drops the oldest sample', () => {
    upsertCandidate(candidate());
    for (let i = 0; i < 40; i += 1) {
      recordMeasurement('moo-deng', measurement({ measuredAt: i, posts: i }));
    }
    const measurements = record('moo-deng').measurements;
    expect(measurements).toHaveLength(24);
    expect(measurements[0]?.posts).toBe(16);
    expect(measurements.at(-1)?.posts).toBe(39);
  });
});

describe('measurementPair', () => {
  it('returns the newest two samples, newest as current', () => {
    upsertCandidate(candidate());
    recordMeasurement('moo-deng', measurement({ measuredAt: 1, posts: 10 }));
    recordMeasurement('moo-deng', measurement({ measuredAt: 2, posts: 20 }));
    recordMeasurement('moo-deng', measurement({ measuredAt: 3, posts: 30 }));
    const { current, previous } = measurementPair(record('moo-deng'));
    expect(current?.posts).toBe(30);
    expect(previous?.posts).toBe(20);
  });

  it('has no previous sample on the first measurement', () => {
    upsertCandidate(candidate());
    recordMeasurement('moo-deng', measurement());
    expect(measurementPair(record('moo-deng')).previous).toBeUndefined();
  });
});

describe('marketGrowth', () => {
  it('says nothing with fewer than two samples', () => {
    upsertCandidate(candidate());
    expect(marketGrowth(record('moo-deng'))).toEqual({});
    recordMarketSample('moo-deng', { at: 1, liquidityUsd: 10, volume1h: 10, trades1h: 10, tokenCount: 1 });
    expect(marketGrowth(record('moo-deng'))).toEqual({});
  });

  it('measures each series against its own baseline', () => {
    upsertCandidate(candidate());
    recordMarketSample('moo-deng', { at: 1, liquidityUsd: 100, volume1h: 200, trades1h: 50, tokenCount: 1 });
    recordMarketSample('moo-deng', { at: 2, liquidityUsd: 150, volume1h: 100, trades1h: 75, tokenCount: 1 });
    expect(marketGrowth(record('moo-deng'))).toEqual({
      liquidityPct: 50,
      volumePct: -50,
      traderPct: 50,
    });
  });

  it('refuses to invent growth from a zero baseline', () => {
    upsertCandidate(candidate());
    recordMarketSample('moo-deng', { at: 1, liquidityUsd: 0, volume1h: 0, trades1h: 0, tokenCount: 0 });
    recordMarketSample('moo-deng', { at: 2, liquidityUsd: 50_000, volume1h: 0, trades1h: 10, tokenCount: 1 });
    const growth = marketGrowth(record('moo-deng'));
    expect(growth.liquidityPct).toBeUndefined();
    expect(growth.traderPct).toBeUndefined();
    // Zero to zero is genuinely no change, not unknown.
    expect(growth.volumePct).toBe(0);
  });

  it('caps market history', () => {
    upsertCandidate(candidate());
    for (let i = 0; i < 60; i += 1) {
      recordMarketSample('moo-deng', { at: i, liquidityUsd: i, volume1h: i, trades1h: i, tokenCount: 1 });
    }
    expect(record('moo-deng').marketHistory).toHaveLength(48);
    expect(record('moo-deng').marketHistory[0]?.at).toBe(12);
  });
});

describe('timeline marks', () => {
  it('keeps the first tokenization and its chain', () => {
    upsertCandidate(candidate());
    markTokenized('moo-deng', { at: 100, chain: 'solana', liquidityUsd: 0 });
    markTokenized('moo-deng', { at: 200, chain: 'base', liquidityUsd: 5_000 });
    const timeline = record('moo-deng').timeline;
    expect(timeline.firstTokenDetectedAt).toBe(100);
    expect(timeline.firstTokenizedChain).toBe('solana');
    // Liquidity arrived later than the token, and is stamped when it appeared.
    expect(timeline.firstLiquidityAt).toBe(200);
  });

  it('records a volume spike only once', () => {
    upsertCandidate(candidate());
    markVolumeSpike('moo-deng', 500);
    markVolumeSpike('moo-deng', 900);
    expect(record('moo-deng').timeline.firstVolumeSpikeAt).toBe(500);
  });
});

describe('recordEvaluation', () => {
  it('adopts the evaluated timeline as the record timeline', () => {
    upsertCandidate(candidate());
    const evaluated = {
      slug: 'moo-deng',
      timeline: { trendDetectedAt: 1, firstTokenDetectedAt: 42 },
    } as EvaluatedTrend;
    recordEvaluation('moo-deng', evaluated);
    expect(record('moo-deng').evaluated).toBe(evaluated);
    expect(record('moo-deng').timeline.firstTokenDetectedAt).toBe(42);
  });
});

describe('pruneTrends', () => {
  it('does nothing while under the cap', () => {
    upsertCandidate(candidate());
    expect(pruneTrends()).toBe(0);
    expect(trendCount()).toBe(1);
  });

  it('evicts unverified low scores before tokenized trends', () => {
    process.env.MAX_ACTIVE_TRENDS = '10';
    resetEnvCache();

    for (let i = 0; i < 12; i += 1) {
      const slug = `filler-${i}`;
      upsertCandidate(candidate({ slug, phrase: slug }));
    }
    upsertCandidate(candidate({ slug: 'tokenized', phrase: 'tokenized' }));
    recordEvaluation('tokenized', {
      slug: 'tokenized',
      tokens: [{}],
      earlyScore: { components: {}, total: 10, unavailable: [] },
      timeline: { trendDetectedAt: 1 },
    } as unknown as EvaluatedTrend);

    const removed = pruneTrends();
    expect(removed).toBe(3);
    expect(trendCount()).toBe(10);
    expect(getTrend('tokenized')).toBeDefined();
  });
});

describe('events', () => {
  it('assigns unique ids and returns newest first', () => {
    const a = pushEvent({ at: 1, slug: 'a', phrase: 'A', kind: 'trend_detected', severity: 'info', message: 'a' });
    const b = pushEvent({ at: 1, slug: 'b', phrase: 'B', kind: 'trend_detected', severity: 'info', message: 'b' });
    expect(a.id).not.toBe(b.id);
    expect(listEvents().map((e) => e.slug)).toEqual(['b', 'a']);
  });

  it('honours the limit and caps total history', () => {
    for (let i = 0; i < 450; i += 1) {
      pushEvent({ at: i, slug: 's', phrase: 'S', kind: 'liquidity', severity: 'info', message: `${i}` });
    }
    expect(listEvents(5)).toHaveLength(5);
    expect(listEvents(1_000)).toHaveLength(400);
    expect(listEvents(1)[0]?.message).toBe('449');
  });
});

describe('resetStore', () => {
  it('clears trends and events', () => {
    upsertCandidate(candidate());
    pushEvent({ at: 1, slug: 'a', phrase: 'A', kind: 'liquidity', severity: 'info', message: 'a' });
    resetStore();
    expect(listTrends()).toEqual([]);
    expect(listEvents()).toEqual([]);
  });
});
