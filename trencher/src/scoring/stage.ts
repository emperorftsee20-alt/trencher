/**
 * Lifecycle staging.
 *
 * The stage is what the operator actually acts on: `EMERGING` is the window,
 * `SATURATED` is the exit. It is derived only from measured facts — a trend with
 * no measurement stays in `DISCOVERY` rather than being guessed forward.
 */

import type { SocialMeasurement, TokenMatch, TrendStage } from '../lib/types';

export const STAGE_LABELS: Record<TrendStage, string> = {
  DISCOVERY: 'Discovery',
  EMERGING: 'Emerging',
  CRYPTO_ENTERING: 'Crypto entering',
  TOKENIZED: 'Tokenized',
  TRADING: 'Trading',
  SATURATED: 'Saturated',
};

/** Ordered so the UI can render a progress rail. */
export const STAGE_ORDER: TrendStage[] = [
  'DISCOVERY',
  'EMERGING',
  'CRYPTO_ENTERING',
  'TOKENIZED',
  'TRADING',
  'SATURATED',
];

const THRESHOLDS = {
  /** Posts in the window below which a trend is not yet "emerging". */
  emergingPosts: 25,
  /** Crypto share of the conversation that counts as crypto arriving. */
  cryptoEnteringPct: 8,
  /** Liquidity that makes a token genuinely tradeable rather than a shell. */
  tradingLiquidityUsd: 15_000,
  tradingVolume1h: 2_000,
  /** Crypto share above which the meme is a trade, not a culture story. */
  saturatedCryptoPct: 55,
  saturatedTokenCount: 4,
} as const;

export interface StageInput {
  measurement?: SocialMeasurement;
  tokens: TokenMatch[];
  socialVelocityPct?: number;
}

export function classifyStage(input: StageInput): TrendStage {
  const { measurement, tokens } = input;
  const tradeable = tokens.filter(
    (t) =>
      t.totalLiquidityUsd >= THRESHOLDS.tradingLiquidityUsd &&
      t.totalVolume1h >= THRESHOLDS.tradingVolume1h,
  );
  const cryptoPct =
    measurement && measurement.posts > 0 ? (measurement.cryptoPosts / measurement.posts) * 100 : undefined;

  if (
    tokens.length >= THRESHOLDS.saturatedTokenCount ||
    (cryptoPct !== undefined && cryptoPct >= THRESHOLDS.saturatedCryptoPct && tradeable.length > 0)
  ) {
    return 'SATURATED';
  }
  if (tradeable.length > 0) return 'TRADING';
  if (tokens.length > 0) return 'TOKENIZED';
  if (cryptoPct !== undefined && cryptoPct >= THRESHOLDS.cryptoEnteringPct) return 'CRYPTO_ENTERING';
  if (measurement && (measurement.cryptoAuthors > 0 || (measurement.communityCounts.crypto ?? 0) > 0)) {
    return 'CRYPTO_ENTERING';
  }
  if (measurement && measurement.posts >= THRESHOLDS.emergingPosts) return 'EMERGING';
  return 'DISCOVERY';
}

/** Where a stage sits on the rail, for sorting and progress rendering. */
export function stageIndex(stage: TrendStage): number {
  const idx = STAGE_ORDER.indexOf(stage);
  return idx === -1 ? 0 : idx;
}

/** The stages worth acting on, used as the default dashboard filter. */
export const ACTIONABLE_STAGES: TrendStage[] = ['EMERGING', 'CRYPTO_ENTERING', 'TOKENIZED'];

export { THRESHOLDS as STAGE_THRESHOLDS };
