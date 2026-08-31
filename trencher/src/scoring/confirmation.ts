/**
 * On-chain confirmation.
 *
 * A trend that is loud on X but flat on-chain is a story; one where volume,
 * liquidity and trader count all move with the conversation is a position. This
 * compares the social growth rate against the on-chain growth rates over the
 * same interval and says how much they agree.
 *
 * `UNKNOWN` is a real answer: with no social baseline there is nothing to
 * confirm, and pretending otherwise would be the whole point of the app wrong.
 */

import type { EvaluatedTrend } from '../lib/types';

export interface ConfirmationInput {
  /** Percent change in posts over the interval. */
  socialPct?: number;
  volumePct?: number;
  liquidityPct?: number;
  /** Percent change in buy+sell count, the closest proxy for trader growth. */
  traderPct?: number;
}

/** Growth below this is noise, not confirmation. */
const MEANINGFUL_PCT = 10;

export function onchainConfirmation(
  input: ConfirmationInput,
): EvaluatedTrend['onchainConfirmation'] {
  const { socialPct, volumePct, liquidityPct, traderPct } = input;
  const onchain = [volumePct, liquidityPct, traderPct].filter(
    (v): v is number => v !== undefined,
  );

  if (socialPct === undefined || onchain.length === 0) {
    return { label: 'UNKNOWN', socialPct, volumePct, liquidityPct, traderPct };
  }

  const rising = onchain.filter((v) => v >= MEANINGFUL_PCT).length;
  const falling = onchain.filter((v) => v <= -MEANINGFUL_PCT).length;
  const socialRising = socialPct >= MEANINGFUL_PCT;

  let label: EvaluatedTrend['onchainConfirmation']['label'];
  if (socialRising && rising >= 2) label = 'STRONG';
  else if (socialRising && rising === 1) label = 'MODERATE';
  else if (socialRising && falling > 0) label = 'WEAK';
  else if (!socialRising && rising >= 2) label = 'WEAK';
  else label = 'NONE';

  return { label, socialPct, volumePct, liquidityPct, traderPct };
}
