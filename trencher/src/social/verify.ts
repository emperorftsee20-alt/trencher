/**
 * Social verification: turn a trend candidate into a measurement.
 *
 * Order of preference:
 *  1. X API v2 — real posts, real authors, real engagement.
 *  2. Grok X Search — model-estimated counts, `source` prefixed `llm:`.
 *
 * When neither is available the result is `undefined` and every social-derived
 * score component is reported as unavailable rather than zero. A missing
 * provider must never look like a quiet trend.
 */

import type { SocialMeasurement, TrendCandidate } from '../lib/types';
import { logger } from '../lib/logger';
import { xMeasureTrend } from './xapi';
import { grokMeasureTrend } from './xai';

const log = logger('verify');

export type MeasurementOrigin = 'x-api' | 'llm' | 'none';

export interface VerificationResult {
  measurement?: SocialMeasurement;
  origin: MeasurementOrigin;
}

export async function verifyTrend(
  candidate: Pick<TrendCandidate, 'slug' | 'phrase' | 'aliases'>,
): Promise<VerificationResult> {
  const fromX = await xMeasureTrend(candidate);
  if (fromX) return { measurement: fromX, origin: 'x-api' };

  const fromLlm = await grokMeasureTrend(candidate);
  if (fromLlm) {
    log.debug('measurement fell back to grok', { slug: candidate.slug });
    return { measurement: fromLlm, origin: 'llm' };
  }
  return { origin: 'none' };
}

/** True when a measurement's numbers are model estimates rather than API data. */
export function isEstimated(measurement: SocialMeasurement | undefined): boolean {
  return measurement !== undefined && measurement.source.startsWith('llm:');
}
