/**
 * Early Score — how attractive a trend is *right now*, before the crowd.
 *
 * Design rules:
 *  - Every component is 0..100 and independently interpretable.
 *  - A component whose inputs are missing is not scored 0. It is dropped and the
 *    remaining weights are renormalised, and the key is listed in `unavailable`.
 *    A dead provider must never look like a dead trend.
 *  - Nothing here rewards a token being expensive, pumping, or already traded.
 *    Lateness is a penalty: `earliness` falls as crypto discovers the meme.
 */

import type { ScoreBreakdown, SocialMeasurement } from '../lib/types';
import { clamp, growthToScore, magnitudeToScore, pctChange } from '../lib/util';
import { communitySpreadScore } from '../social/categories';

export const WEIGHTS = {
  socialVelocity: 22,
  authorVelocity: 12,
  communitySpread: 16,
  organicity: 14,
  earliness: 16,
  magnitude: 10,
  engagementVelocity: 10,
} as const;

export type ComponentKey = keyof typeof WEIGHTS;

export const COMPONENT_LABELS: Record<ComponentKey, string> = {
  socialVelocity: 'Post velocity',
  authorVelocity: 'New voices',
  communitySpread: 'Community spread',
  organicity: 'Organic (not shilled)',
  earliness: 'Still early',
  magnitude: 'Conversation size',
  engagementVelocity: 'Engagement velocity',
};

export interface EarlyScoreInput {
  measurement?: SocialMeasurement;
  previous?: SocialMeasurement;
  /** How many tokens have already been found for this trend. */
  tokenCount: number;
}

export interface Velocities {
  socialVelocityPct?: number;
  authorVelocityPct?: number;
  engagementVelocityPct?: number;
}

/**
 * Growth between two samples. Both must exist and describe the same window,
 * otherwise a 1h sample would be compared against a 6h one.
 */
export function velocities(
  current: SocialMeasurement | undefined,
  previous: SocialMeasurement | undefined,
): Velocities {
  if (!current || !previous || current.window !== previous.window) return {};
  if (previous.measuredAt >= current.measuredAt) return {};
  return {
    socialVelocityPct: pctChange(previous.posts, current.posts),
    authorVelocityPct: pctChange(previous.uniqueAuthors, current.uniqueAuthors),
    engagementVelocityPct: pctChange(previous.engagement, current.engagement),
  };
}

export interface Organicity {
  organicPct?: number;
  contaminationPct?: number;
}

export function organicity(measurement: SocialMeasurement | undefined): Organicity {
  if (!measurement || measurement.posts <= 0) return {};
  const contaminationPct = (measurement.cryptoPosts / measurement.posts) * 100;
  return { organicPct: 100 - contaminationPct, contaminationPct };
}

/**
 * How early we are. Falls with the share of crypto chatter and with each token
 * that already exists — the second token is much worse news than the first.
 */
export function earlinessScore(
  measurement: SocialMeasurement | undefined,
  tokenCount: number,
): number | undefined {
  if (!measurement) return undefined;
  const contamination = measurement.posts > 0 ? (measurement.cryptoPosts / measurement.posts) * 100 : 0;
  const tokenPenalty = tokenCount === 0 ? 0 : Math.min(70, 25 + (tokenCount - 1) * 15);
  return clamp(100 - contamination * 1.4 - tokenPenalty);
}

export function computeEarlyScore(input: EarlyScoreInput): ScoreBreakdown {
  const { measurement, previous, tokenCount } = input;
  const v = velocities(measurement, previous);
  const o = organicity(measurement);

  const raws: Record<ComponentKey, number | undefined> = {
    socialVelocity: growthToScore(v.socialVelocityPct, 120),
    authorVelocity: growthToScore(v.authorVelocityPct, 80),
    communitySpread: measurement ? communitySpreadScore(measurement.communityCounts) : undefined,
    organicity: o.organicPct === undefined ? undefined : clamp(o.organicPct),
    earliness: earlinessScore(measurement, tokenCount),
    magnitude: magnitudeToScore(measurement?.posts, 20_000),
    engagementVelocity: growthToScore(v.engagementVelocityPct, 150),
  };

  const available = (Object.keys(WEIGHTS) as ComponentKey[]).filter(
    (key) => raws[key] !== undefined,
  );
  const totalWeight = available.reduce((a, key) => a + WEIGHTS[key], 0);

  const components: ScoreBreakdown['components'] = {};
  let total = 0;
  for (const key of available) {
    const raw = raws[key] as number;
    // Renormalise so a partial set of providers still produces a 0..100 score.
    const weight = totalWeight === 0 ? 0 : WEIGHTS[key] / totalWeight;
    const points = raw * weight;
    components[key] = { raw: Math.round(raw * 10) / 10, weight, points: Math.round(points * 10) / 10 };
    total += points;
  }

  return {
    components,
    total: Math.round(total * 10) / 10,
    unavailable: (Object.keys(WEIGHTS) as ComponentKey[]).filter((key) => raws[key] === undefined),
  };
}

/**
 * Confidence in the score itself: how much of the weight was actually measured.
 * A score built from two components out of seven is not the same claim as one
 * built from all of them, and the UI must be able to say so.
 */
export function scoreCoverage(breakdown: ScoreBreakdown): number {
  const covered = Object.keys(breakdown.components) as ComponentKey[];
  const total = Object.values(WEIGHTS).reduce((a, w) => a + w, 0);
  const got = covered.reduce((a, key) => a + (WEIGHTS[key] ?? 0), 0);
  return total === 0 ? 0 : Math.round((got / total) * 100);
}
