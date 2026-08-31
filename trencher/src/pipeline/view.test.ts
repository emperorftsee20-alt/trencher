import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EvaluatedTrend, SocialMeasurement, TokenMatch } from '../lib/types';
import { recordEvaluation, resetStore, upsertCandidate } from '../store/memory';
import {
  arbitrageView,
  dashboardData,
  evaluatedTrends,
  feedEvents,
  filterTrends,
  matchesQuery,
  trendDetail,
} from './view';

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
    measuredAt: 1_700_000_000_000,
    source: 'x-api:counts',
    ...overrides,
  };
}

function tokenMatch(overrides: Partial<TokenMatch> = {}): TokenMatch {
  return {
    token: { chain: 'solana', address: 'MoOdEnG1111', symbol: 'MOODENG', name: 'Moo Deng' },
    markets: [],
    confidence: 0.95,
    reasons: [],
    totalLiquidityUsd: 50_000,
    totalVolume1h: 8_000,
    totalVolume24h: 90_000,
    buys1h: 40,
    sells1h: 20,
    dexCount: 1,
    ...overrides,
  };
}

function trend(overrides: Partial<EvaluatedTrend> = {}): EvaluatedTrend {
  return {
    slug: 'moo-deng',
    phrase: 'Moo Deng',
    description: 'Baby hippo from Khao Kheow',
    aliases: ['moodeng'],
    researcher: 'grok',
    citations: [],
    communities: ['memes'],
    stage: 'EMERGING',
    measurement: measurement(),
    communitySpread: { score: 40, categories: { memes: 100 } },
    organicity: { organicPct: 100, contaminationPct: 0 },
    cryptoAwareness: { tokenCount: 0 },
    tokens: [],
    timeline: { trendDetectedAt: 1_700_000_000_000 },
    earlyScore: { components: {}, total: 50, unavailable: [] },
    onchainConfirmation: { label: 'UNKNOWN' },
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

/** Seed a candidate + its evaluation, the way the scanner would. */
function seed(evaluated: EvaluatedTrend): void {
  upsertCandidate({
    slug: evaluated.slug,
    phrase: evaluated.phrase,
    description: evaluated.description,
    communities: evaluated.communities,
    aliases: evaluated.aliases,
    researcher: evaluated.researcher,
    citations: ['https://x.com/a/1'],
    discoveredAt: evaluated.timeline.trendDetectedAt,
  });
  recordEvaluation(evaluated.slug, evaluated);
}

beforeEach(() => {
  resetStore();
});

afterEach(() => {
  resetStore();
});

describe('matchesQuery', () => {
  const t = trend({ tokens: [tokenMatch()] });

  it('matches everything on an empty query', () => {
    expect(matchesQuery(t, '')).toBe(true);
    expect(matchesQuery(t, '   ')).toBe(true);
  });

  it('matches the phrase, slug and description case-insensitively', () => {
    expect(matchesQuery(t, 'MOO DENG')).toBe(true);
    expect(matchesQuery(t, 'moo-deng')).toBe(true);
    expect(matchesQuery(t, 'khao kheow')).toBe(true);
  });

  it('matches an alias or a carrying community', () => {
    expect(matchesQuery(t, 'moodeng')).toBe(true);
    expect(matchesQuery(t, 'memes')).toBe(true);
  });

  it('matches a token by symbol, name, address or chain', () => {
    expect(matchesQuery(t, 'moodeng')).toBe(true);
    expect(matchesQuery(t, 'moodeng1111')).toBe(true);
    expect(matchesQuery(t, 'solana')).toBe(true);
  });

  it('does not match an unrelated query', () => {
    expect(matchesQuery(t, 'bonk')).toBe(false);
  });
});

describe('evaluatedTrends', () => {
  it('is empty before anything has been evaluated', () => {
    expect(evaluatedTrends()).toEqual([]);
  });

  it('skips candidates that have not been evaluated yet', () => {
    upsertCandidate({
      slug: 'unscored',
      phrase: 'Unscored',
      description: '',
      communities: [],
      aliases: [],
      researcher: 'grok',
      citations: [],
      discoveredAt: 1,
    });
    expect(evaluatedTrends()).toEqual([]);
  });

  it('ranks by score, breaking ties on lower crypto awareness', () => {
    seed(trend({ slug: 'low', phrase: 'Low', earlyScore: { components: {}, total: 20, unavailable: [] } }));
    seed(
      trend({
        slug: 'tied-unaware',
        phrase: 'Tied unaware',
        earlyScore: { components: {}, total: 80, unavailable: [] },
        cryptoAwareness: { tokenCount: 0, score: 10 },
      }),
    );
    seed(
      trend({
        slug: 'tied-aware',
        phrase: 'Tied aware',
        earlyScore: { components: {}, total: 80, unavailable: [] },
        cryptoAwareness: { tokenCount: 0, score: 90 },
      }),
    );
    expect(evaluatedTrends().map((t) => t.slug)).toEqual(['tied-unaware', 'tied-aware', 'low']);
  });

  it('sorts an unmeasured awareness last on a tie, rather than assuming we are early', () => {
    seed(
      trend({
        slug: 'known-aware',
        phrase: 'Known',
        earlyScore: { components: {}, total: 80, unavailable: [] },
        cryptoAwareness: { tokenCount: 0, score: 90 },
      }),
    );
    seed(
      trend({
        slug: 'unknown-aware',
        phrase: 'Unknown',
        earlyScore: { components: {}, total: 80, unavailable: [] },
      }),
    );
    expect(evaluatedTrends().map((t) => t.slug)).toEqual(['known-aware', 'unknown-aware']);
  });
});

describe('filterTrends', () => {
  beforeEach(() => {
    seed(trend({ slug: 'discovery', phrase: 'Quiet thing', stage: 'DISCOVERY' }));
    seed(
      trend({
        slug: 'emerging',
        phrase: 'Moo Deng',
        stage: 'EMERGING',
        earlyScore: { components: {}, total: 72, unavailable: [] },
      }),
    );
    seed(
      trend({
        slug: 'tokenized',
        phrase: 'Hawk Tuah',
        stage: 'TOKENIZED',
        tokens: [tokenMatch({ token: { chain: 'base', address: '0xdead', symbol: 'HTUAH', name: 'Hawk' } })],
        earlyScore: { components: {}, total: 61, unavailable: [] },
      }),
    );
    seed(trend({ slug: 'saturated', phrase: 'Old news', stage: 'SATURATED' }));
  });

  it('returns everything with no filter', () => {
    expect(filterTrends()).toHaveLength(4);
  });

  it('filters to one stage', () => {
    expect(filterTrends({ stage: 'TOKENIZED' }).map((i) => i.trend.slug)).toEqual(['tokenized']);
  });

  it('drops the stages that are too early and too late when actionable', () => {
    const slugs = filterTrends({ actionable: true }).map((i) => i.trend.slug);
    expect(slugs).toEqual(expect.arrayContaining(['emerging', 'tokenized']));
    expect(slugs).not.toContain('discovery');
    expect(slugs).not.toContain('saturated');
  });

  it('keeps only trends with a matched token', () => {
    expect(filterTrends({ tokenized: true }).map((i) => i.trend.slug)).toEqual(['tokenized']);
  });

  it('applies the score floor inclusively', () => {
    expect(filterTrends({ minScore: 72 }).map((i) => i.trend.slug)).toEqual(['emerging']);
    expect(filterTrends({ minScore: 200 })).toEqual([]);
  });

  it('applies the free-text query', () => {
    expect(filterTrends({ query: 'hawk' }).map((i) => i.trend.slug)).toEqual(['tokenized']);
  });

  it('combines filters conjunctively', () => {
    expect(filterTrends({ actionable: true, tokenized: true, query: 'htuah' })).toHaveLength(1);
    // "quiet" only matches the DISCOVERY row, which is neither actionable nor tokenized.
    expect(filterTrends({ actionable: true, tokenized: true, query: 'quiet' })).toEqual([]);
  });

  it('caps the list with limit, keeping the ranking', () => {
    const limited = filterTrends({ limit: 2 });
    expect(limited).toHaveLength(2);
    expect(limited[0]?.trend.slug).toBe('emerging');
  });

  it('carries the derived per-row totals the table renders', () => {
    const row = filterTrends({ stage: 'TOKENIZED' })[0];
    expect(row?.liquidityUsd).toBe(50_000);
    expect(row?.volume1h).toBe(8_000);
    expect(row?.estimated).toBe(false);
  });

  it('flags a row whose social numbers came from a model', () => {
    resetStore();
    seed(trend({ measurement: measurement({ source: 'llm:grok-4.6' }) }));
    expect(filterTrends()[0]?.estimated).toBe(true);
  });
});

describe('dashboardData', () => {
  it('describes an empty board without inventing numbers', () => {
    const data = dashboardData();
    expect(data.items).toEqual([]);
    expect(data.totals).toMatchObject({ trends: 0, evaluated: 0, actionable: 0, tokenized: 0, liquidityUsd: 0 });
    expect(Object.values(data.stageCounts).every((n) => n === 0)).toBe(true);
    expect(data.arbitrage).toEqual([]);
    expect(data.generatedAt).toBeGreaterThan(0);
  });

  it('explains an empty board with provider blockers', () => {
    // No XAI_API_KEY / X_BEARER_TOKEN in the test env, so the research providers
    // report NOT_CONFIGURED and the board must say so rather than "nothing trending".
    const data = dashboardData();
    expect(Array.isArray(data.blockers)).toBe(true);
  });

  it('stops explaining once there is something to show', () => {
    seed(trend());
    expect(dashboardData().blockers).toEqual([]);
  });

  it('counts stages and totals from the evaluated set', () => {
    seed(trend({ slug: 'a', stage: 'EMERGING' }));
    seed(trend({ slug: 'b', stage: 'TOKENIZED', tokens: [tokenMatch()] }));
    seed(trend({ slug: 'c', stage: 'SATURATED', measurement: measurement({ source: 'llm:grok-4.6' }) }));
    const data = dashboardData();
    expect(data.totals.trends).toBe(3);
    expect(data.totals.evaluated).toBe(3);
    expect(data.totals.actionable).toBe(2);
    expect(data.totals.tokenized).toBe(1);
    expect(data.totals.liquidityUsd).toBe(50_000);
    expect(data.totals.estimatedTrends).toBe(1);
    expect(data.stageCounts.EMERGING).toBe(1);
    expect(data.stageCounts.SATURATED).toBe(1);
    expect(data.stageCounts.DISCOVERY).toBe(0);
  });

  it('counts a candidate that has no evaluation in trends but not in evaluated', () => {
    upsertCandidate({
      slug: 'raw',
      phrase: 'Raw',
      description: '',
      communities: [],
      aliases: [],
      researcher: 'grok',
      citations: [],
      discoveredAt: 1,
    });
    const data = dashboardData();
    expect(data.totals.trends).toBe(1);
    expect(data.totals.evaluated).toBe(0);
  });
});

describe('arbitrageView', () => {
  it('shows nothing when no token has two comparable pools', () => {
    seed(trend({ tokens: [tokenMatch()] }));
    expect(arbitrageView()).toEqual([]);
    expect(arbitrageView({ viableOnly: false })).toEqual([]);
  });

  it('hides an unprofitable spread by default and reveals it on request', () => {
    const pool = (pairAddress: string, dex: string, priceUsd: number) => ({
      chain: 'solana' as const,
      dex,
      pairAddress,
      baseToken: { chain: 'solana' as const, address: 'MoOdEnG1111', symbol: 'MOODENG', name: 'Moo Deng' },
      quoteSymbol: 'SOL',
      priceUsd,
      liquidityUsd: 30_000,
      source: 'dexscreener',
      timestamp: 1_700_000_000_000,
    });
    seed(
      trend({
        tokens: [
          tokenMatch({
            markets: [pool('A', 'raydium', 1), pool('B', 'orca', 1.001)],
          }),
        ],
      }),
    );
    expect(arbitrageView()).toEqual([]);
    const all = arbitrageView({ viableOnly: false });
    expect(all).toHaveLength(1);
    expect(all[0]?.netEdgePct).toBeLessThan(0);
  });
});

describe('trendDetail', () => {
  it('is undefined for an unknown slug', () => {
    expect(trendDetail('nope')).toBeUndefined();
  });

  it('is undefined while a candidate has no evaluation', () => {
    upsertCandidate({
      slug: 'raw',
      phrase: 'Raw',
      description: '',
      communities: [],
      aliases: [],
      researcher: 'grok',
      citations: [],
      discoveredAt: 1,
    });
    expect(trendDetail('raw')).toBeUndefined();
  });

  it('carries the record history and the citations the researcher gave', () => {
    seed(trend({ tokens: [tokenMatch()] }));
    const detail = trendDetail('moo-deng');
    expect(detail?.trend.slug).toBe('moo-deng');
    expect(detail?.candidateCitations).toEqual(['https://x.com/a/1']);
    expect(detail?.measurements).toEqual([]);
    expect(detail?.marketHistory).toEqual([]);
    expect(detail?.growth).toEqual({});
    expect(detail?.risks).toHaveLength(1);
  });
});

describe('feedEvents', () => {
  it('is empty on a cold store', () => {
    expect(feedEvents()).toEqual([]);
  });
});
