import { describe, expect, it } from 'vitest';
import type { EvaluatedTrend, TokenMatch } from '../lib/types';
import { matchesRule, transitionEvents } from './engine';

function tokenMatch(overrides: Partial<TokenMatch> = {}): TokenMatch {
  return {
    token: { chain: 'solana', address: 'MoOdEnG1111', symbol: 'MOODENG', name: 'Moo Deng' },
    markets: [],
    confidence: 0.95,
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

function trend(overrides: Partial<EvaluatedTrend> = {}): EvaluatedTrend {
  return {
    slug: 'moo-deng',
    phrase: 'Moo Deng',
    description: 'Baby hippo',
    aliases: [],
    researcher: 'grok',
    citations: [],
    communities: ['memes'],
    stage: 'EMERGING',
    communitySpread: { score: 10, categories: { memes: 10 } },
    organicity: {},
    cryptoAwareness: { tokenCount: 0 },
    tokens: [],
    timeline: { trendDetectedAt: 1_700_000_000_000 },
    earlyScore: { components: {}, total: 0, unavailable: [] },
    onchainConfirmation: { label: 'UNKNOWN' },
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

const AT = 1_700_000_100_000;

describe('transitionEvents', () => {
  it('announces a brand new trend exactly once', () => {
    const first = transitionEvents(undefined, trend(), AT);
    expect(first.map((e) => e.kind)).toContain('trend_detected');
    expect(first[0]?.message).toContain('grok');

    const second = transitionEvents(trend(), trend(), AT);
    expect(second.map((e) => e.kind)).not.toContain('trend_detected');
  });

  it('stamps every event with the passed clock, never its own', () => {
    for (const event of transitionEvents(undefined, trend(), AT)) {
      expect(event.at).toBe(AT);
      expect(event.slug).toBe('moo-deng');
    }
  });

  it('fires acceleration on the crossing and stays quiet while it holds', () => {
    const fast = trend({ socialVelocityPct: 150 });
    const crossing = transitionEvents(trend({ socialVelocityPct: 10 }), fast, AT);
    expect(crossing.map((e) => e.kind)).toContain('trend_accelerating');

    const sustained = transitionEvents(fast, trend({ socialVelocityPct: 200 }), AT);
    expect(sustained.map((e) => e.kind)).not.toContain('trend_accelerating');
  });

  it('does not invent acceleration when velocity is unmeasured', () => {
    const events = transitionEvents(trend(), trend({ socialVelocityPct: undefined }), AT);
    expect(events.map((e) => e.kind)).not.toContain('trend_accelerating');
  });

  it('reports a community crossing and names the non-crypto carriers', () => {
    const events = transitionEvents(
      trend({ communitySpread: { score: 20, categories: { memes: 5 } } }),
      trend({
        communitySpread: { score: 65, categories: { memes: 5, gaming: 5, music: 5, crypto: 40 } },
      }),
      AT,
    );
    const spread = events.find((e) => e.kind === 'community_spread');
    expect(spread?.message).toContain('gaming');
    expect(spread?.message).not.toContain('crypto');
  });

  it('alerts the first time crypto shows up, at alert severity', () => {
    const events = transitionEvents(
      trend(),
      trend({ timeline: { trendDetectedAt: 1, firstCryptoSignalAt: AT } }),
      AT,
    );
    const crypto = events.find((e) => e.kind === 'crypto_awareness');
    expect(crypto?.severity).toBe('alert');
    expect(crypto?.message).toContain('started talking');
  });

  it('warns that the window is closing when awareness climbs later', () => {
    const before = trend({
      timeline: { trendDetectedAt: 1, firstCryptoSignalAt: 2 },
      cryptoAwareness: { tokenCount: 0, score: 10 },
    });
    const after = trend({
      timeline: { trendDetectedAt: 1, firstCryptoSignalAt: 2 },
      cryptoAwareness: { tokenCount: 0, score: 55 },
    });
    const events = transitionEvents(before, after, AT);
    expect(events.find((e) => e.kind === 'crypto_awareness')?.message).toContain('closing');
  });

  it('reports a token with its chain and match confidence', () => {
    const events = transitionEvents(trend(), trend({ tokens: [tokenMatch()] }), AT);
    const token = events.find((e) => e.kind === 'token_detected');
    expect(token?.message).toContain('$MOODENG');
    expect(token?.message).toContain('solana');
    expect(token?.message).toContain('95%');
  });

  it('stays quiet when the token count does not grow', () => {
    const withToken = trend({ tokens: [tokenMatch()] });
    const events = transitionEvents(withToken, withToken, AT);
    expect(events.map((e) => e.kind)).not.toContain('token_detected');
  });

  it('reports real liquidity once, on the crossing', () => {
    const thin = trend({ tokens: [tokenMatch({ totalLiquidityUsd: 900 })] });
    const deep = trend({ tokens: [tokenMatch({ totalLiquidityUsd: 42_000 })] });
    const crossing = transitionEvents(thin, deep, AT);
    expect(crossing.find((e) => e.kind === 'liquidity')?.message).toContain('$42.0K');

    const deeper = trend({ tokens: [tokenMatch({ totalLiquidityUsd: 90_000 })] });
    expect(transitionEvents(deep, deeper, AT).map((e) => e.kind)).not.toContain('liquidity');
  });

  it('marks saturation once, and only as info — it is an exit, not an opportunity', () => {
    const saturated = trend({ stage: 'SATURATED' });
    const events = transitionEvents(trend({ stage: 'TRADING' }), saturated, AT);
    const event = events.find((e) => e.kind === 'saturated');
    expect(event?.severity).toBe('info');
    expect(transitionEvents(saturated, saturated, AT).map((e) => e.kind)).not.toContain('saturated');
  });

  it('emits several events at once when a trend jumps stages', () => {
    const events = transitionEvents(
      undefined,
      trend({
        stage: 'TRADING',
        socialVelocityPct: 400,
        communitySpread: { score: 80, categories: { memes: 10, gaming: 10 } },
        timeline: { trendDetectedAt: 1, firstCryptoSignalAt: AT },
        tokens: [tokenMatch({ totalLiquidityUsd: 200_000 })],
      }),
      AT,
    );
    expect(new Set(events.map((e) => e.kind))).toEqual(
      new Set([
        'trend_detected',
        'trend_accelerating',
        'community_spread',
        'crypto_awareness',
        'token_detected',
        'liquidity',
      ]),
    );
  });
});

describe('matchesRule', () => {
  it('scopes a rule to one trend when a slug is given', () => {
    const t = trend({ earlyScore: { components: {}, total: 90, unavailable: [] } });
    expect(matchesRule(t, { kind: 'early_score', threshold: 50, slug: 'other' })).toBe(false);
    expect(matchesRule(t, { kind: 'early_score', threshold: 50, slug: 'moo-deng' })).toBe(true);
  });

  it('compares each rule kind against the right measurement', () => {
    const t = trend({
      earlyScore: { components: {}, total: 70, unavailable: [] },
      socialVelocityPct: 120,
      communitySpread: { score: 60, categories: {} },
      tokens: [tokenMatch()],
      stage: 'CRYPTO_ENTERING',
    });
    expect(matchesRule(t, { kind: 'early_score', threshold: 70 })).toBe(true);
    expect(matchesRule(t, { kind: 'velocity', threshold: 121 })).toBe(false);
    expect(matchesRule(t, { kind: 'spread', threshold: 60 })).toBe(true);
    expect(matchesRule(t, { kind: 'tokenized' })).toBe(true);
    expect(matchesRule(t, { kind: 'crypto_entering' })).toBe(true);
  });

  it('never matches on an unmeasured velocity', () => {
    expect(matchesRule(trend(), { kind: 'velocity', threshold: 0 })).toBe(false);
  });

  it('rejects an unknown rule kind rather than matching everything', () => {
    expect(matchesRule(trend(), { kind: 'vibes', threshold: 0 })).toBe(false);
  });
});
