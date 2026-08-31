import { describe, expect, it } from 'vitest';
import type { SocialMeasurement } from '../lib/types';
import {
  WEIGHTS,
  computeEarlyScore,
  earlinessScore,
  organicity,
  scoreCoverage,
  velocities,
} from './early';

function measurement(overrides: Partial<SocialMeasurement> = {}): SocialMeasurement {
  return {
    window: '1h',
    posts: 400,
    uniqueAuthors: 250,
    engagement: 12_000,
    cryptoPosts: 40,
    organicPosts: 360,
    cryptoAuthors: 20,
    communityCounts: { memes: 120, creators: 100, gaming: 80 },
    measuredAt: 1_700_000_000_000,
    source: 'xapi',
    ...overrides,
  };
}

describe('velocities', () => {
  it('needs two samples of the same window', () => {
    const prev = measurement({ posts: 100, uniqueAuthors: 50, engagement: 1_000, measuredAt: 1 });
    const cur = measurement({ posts: 150, uniqueAuthors: 75, engagement: 2_000, measuredAt: 2 });
    const v = velocities(cur, prev);
    expect(v.socialVelocityPct).toBe(50);
    expect(v.authorVelocityPct).toBe(50);
    expect(v.engagementVelocityPct).toBe(100);
  });

  it('refuses to compare different windows', () => {
    const prev = measurement({ window: '24h', posts: 100, measuredAt: 1 });
    const cur = measurement({ window: '1h', posts: 150, measuredAt: 2 });
    expect(velocities(cur, prev)).toEqual({});
  });

  it('refuses to compare out-of-order samples', () => {
    const prev = measurement({ posts: 100, measuredAt: 5 });
    const cur = measurement({ posts: 150, measuredAt: 5 });
    expect(velocities(cur, prev)).toEqual({});
  });

  it('returns nothing when there is no history at all', () => {
    expect(velocities(measurement(), undefined)).toEqual({});
    expect(velocities(undefined, measurement())).toEqual({});
  });
});

describe('organicity', () => {
  it('splits organic from contaminated share', () => {
    const o = organicity(measurement({ posts: 200, cryptoPosts: 50 }));
    expect(o.contaminationPct).toBe(25);
    expect(o.organicPct).toBe(75);
  });

  it('says nothing when there are no posts to divide by', () => {
    expect(organicity(measurement({ posts: 0 }))).toEqual({});
    expect(organicity(undefined)).toEqual({});
  });
});

describe('earlinessScore', () => {
  it('is undefined without a measurement — absence is not lateness', () => {
    expect(earlinessScore(undefined, 0)).toBeUndefined();
  });

  it('is highest for clean culture with no token yet', () => {
    expect(earlinessScore(measurement({ posts: 100, cryptoPosts: 0 }), 0)).toBe(100);
  });

  it('penalises the first token hard and each extra one more', () => {
    const clean = measurement({ posts: 100, cryptoPosts: 0 });
    const none = earlinessScore(clean, 0) as number;
    const one = earlinessScore(clean, 1) as number;
    const three = earlinessScore(clean, 3) as number;
    expect(one).toBeLessThan(none);
    expect(three).toBeLessThan(one);
    // The penalty is capped, so a swarm of tokens cannot push the score negative.
    expect(earlinessScore(clean, 50)).toBeGreaterThanOrEqual(0);
  });

  it('falls as crypto chatter takes over the conversation', () => {
    const early = earlinessScore(measurement({ posts: 100, cryptoPosts: 5 }), 0) as number;
    const late = earlinessScore(measurement({ posts: 100, cryptoPosts: 60 }), 0) as number;
    expect(late).toBeLessThan(early);
  });
});

describe('computeEarlyScore', () => {
  it('drops unmeasurable components instead of scoring them zero', () => {
    // No previous sample ⇒ all three velocity components are unknown.
    const breakdown = computeEarlyScore({ measurement: measurement(), tokenCount: 0 });
    expect(breakdown.unavailable).toEqual(
      expect.arrayContaining(['socialVelocity', 'authorVelocity', 'engagementVelocity']),
    );
    expect(Object.keys(breakdown.components)).not.toContain('socialVelocity');
  });

  it('renormalises the surviving weights to sum to 1', () => {
    const breakdown = computeEarlyScore({ measurement: measurement(), tokenCount: 0 });
    const weightSum = Object.values(breakdown.components).reduce((a, c) => a + c.weight, 0);
    expect(weightSum).toBeCloseTo(1, 6);
  });

  it('keeps the total inside 0..100 even on a partial set', () => {
    const breakdown = computeEarlyScore({ measurement: measurement(), tokenCount: 0 });
    expect(breakdown.total).toBeGreaterThan(0);
    expect(breakdown.total).toBeLessThanOrEqual(100);
  });

  it('reports every component as unavailable when there is no measurement', () => {
    const breakdown = computeEarlyScore({ tokenCount: 0 });
    expect(breakdown.components).toEqual({});
    expect(breakdown.total).toBe(0);
    expect(breakdown.unavailable).toHaveLength(Object.keys(WEIGHTS).length);
  });

  it('scores a full set of inputs across all seven components', () => {
    const previous = measurement({ posts: 100, uniqueAuthors: 60, engagement: 3_000, measuredAt: 1 });
    const current = measurement({ posts: 400, uniqueAuthors: 250, engagement: 24_000, measuredAt: 2 });
    const breakdown = computeEarlyScore({ measurement: current, previous, tokenCount: 0 });
    expect(Object.keys(breakdown.components)).toHaveLength(Object.keys(WEIGHTS).length);
    expect(breakdown.unavailable).toEqual([]);
  });

  it('ranks an already-tokenized trend below an untouched one', () => {
    const m = measurement();
    const virgin = computeEarlyScore({ measurement: m, tokenCount: 0 });
    const crowded = computeEarlyScore({ measurement: m, tokenCount: 4 });
    expect(crowded.total).toBeLessThan(virgin.total);
  });
});

describe('scoreCoverage', () => {
  it('is 100 only when every component was measured', () => {
    const previous = measurement({ posts: 100, uniqueAuthors: 60, engagement: 3_000, measuredAt: 1 });
    const current = measurement({ measuredAt: 2 });
    expect(scoreCoverage(computeEarlyScore({ measurement: current, previous, tokenCount: 0 }))).toBe(100);
  });

  it('is zero when nothing could be measured', () => {
    expect(scoreCoverage(computeEarlyScore({ tokenCount: 0 }))).toBe(0);
  });

  it('reports the measured share of total weight', () => {
    const breakdown = computeEarlyScore({ measurement: measurement(), tokenCount: 0 });
    const missing = WEIGHTS.socialVelocity + WEIGHTS.authorVelocity + WEIGHTS.engagementVelocity;
    const total = Object.values(WEIGHTS).reduce((a, w) => a + w, 0);
    expect(scoreCoverage(breakdown)).toBe(Math.round(((total - missing) / total) * 100));
  });
});
