/**
 * Compose everything into the object the UI and API return.
 *
 * The only place that knows how a stored record becomes an `EvaluatedTrend`, so
 * the dashboard, the API routes and the alert engine can never disagree about
 * what a trend's score or stage is.
 */

import type { EvaluatedTrend, TokenMatch } from '../lib/types';
import { clamp } from '../lib/util';
import { communitySpreadScore } from '../social/categories';
import { marketGrowth, measurementPair, type TrendRecord } from '../store/memory';
import { computeEarlyScore, organicity, velocities } from './early';
import { onchainConfirmation } from './confirmation';
import { classifyStage } from './stage';

/** How thoroughly crypto has discovered the meme. High is late. */
export function cryptoAwarenessScore(
  cryptoPostPct: number | undefined,
  tokenCount: number,
): number | undefined {
  if (cryptoPostPct === undefined && tokenCount === 0) return undefined;
  return clamp((cryptoPostPct ?? 0) * 1.4 + Math.min(60, tokenCount * 20));
}

export function evaluateRecord(record: TrendRecord, tokens: TokenMatch[]): EvaluatedTrend {
  const { current, previous } = measurementPair(record);
  const v = velocities(current, previous);
  const o = organicity(current);
  const growth = marketGrowth(record);

  const earlyScore = computeEarlyScore({
    measurement: current,
    previous,
    tokenCount: tokens.length,
  });

  const stage = classifyStage({
    measurement: current,
    tokens,
    socialVelocityPct: v.socialVelocityPct,
  });

  return {
    slug: record.candidate.slug,
    phrase: record.candidate.phrase,
    description: record.candidate.description,
    aliases: record.candidate.aliases,
    researcher: record.candidate.researcher,
    citations: record.candidate.citations,
    communities: record.candidate.communities,
    stage,
    measurement: current,
    previousMeasurement: previous,
    socialVelocityPct: v.socialVelocityPct,
    authorVelocityPct: v.authorVelocityPct,
    engagementVelocityPct: v.engagementVelocityPct,
    communitySpread: {
      score: current ? communitySpreadScore(current.communityCounts) : 0,
      categories: current?.communityCounts ?? {},
    },
    organicity: o,
    cryptoAwareness: {
      score: cryptoAwarenessScore(o.contaminationPct, tokens.length),
      tokenCount: tokens.length,
      cryptoPostPct: o.contaminationPct,
    },
    tokens,
    timeline: record.timeline,
    earlyScore,
    onchainConfirmation: onchainConfirmation({
      socialPct: v.socialVelocityPct,
      volumePct: growth.volumePct,
      liquidityPct: growth.liquidityPct,
      traderPct: growth.traderPct,
    }),
    updatedAt: Date.now(),
  };
}

/** Default ranking: score first, then how early we still are. */
export function rankTrends(trends: EvaluatedTrend[]): EvaluatedTrend[] {
  return [...trends].sort((a, b) => {
    const byScore = b.earlyScore.total - a.earlyScore.total;
    if (Math.abs(byScore) > 0.01) return byScore;
    return (a.cryptoAwareness.score ?? 100) - (b.cryptoAwareness.score ?? 100);
  });
}
