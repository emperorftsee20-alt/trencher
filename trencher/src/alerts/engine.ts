/**
 * Alert engine.
 *
 * Pure: it takes the previous and current evaluation of a trend and returns the
 * events that transition implies. No I/O, no clock beyond the timestamp passed
 * in, so the rules are unit-testable and the same transition can never emit
 * twice from two different call sites.
 */

import type { EvaluatedTrend, FeedEvent } from '../lib/types';
import { formatPct, formatUsd } from '../lib/util';

/** Post growth that counts as acceleration rather than drift. */
const ACCELERATION_PCT = 80;
const SPREAD_CROSSING = 50;
const AWARENESS_CROSSING = 40;
const REAL_LIQUIDITY_USD = 15_000;

type Draft = Omit<FeedEvent, 'id'>;

function crossed(before: number | undefined, after: number | undefined, threshold: number): boolean {
  if (after === undefined || after < threshold) return false;
  return before === undefined || before < threshold;
}

export function transitionEvents(
  before: EvaluatedTrend | undefined,
  after: EvaluatedTrend,
  at = Date.now(),
): Draft[] {
  const events: Draft[] = [];
  const base = { at, slug: after.slug, phrase: after.phrase };

  if (!before) {
    events.push({
      ...base,
      kind: 'trend_detected',
      severity: 'info',
      message: `New trend "${after.phrase}" detected by ${after.researcher}.`,
    });
  }

  const velocity = after.socialVelocityPct;
  const wasAccelerating = (before?.socialVelocityPct ?? 0) >= ACCELERATION_PCT;
  if (velocity !== undefined && velocity >= ACCELERATION_PCT && !wasAccelerating) {
    events.push({
      ...base,
      kind: 'trend_accelerating',
      severity: 'notable',
      message: `"${after.phrase}" posts ${formatPct(velocity)} since the last sample.`,
    });
  }

  if (crossed(before?.communitySpread.score, after.communitySpread.score, SPREAD_CROSSING)) {
    const carriers = Object.keys(after.communitySpread.categories)
      .filter((c) => c !== 'crypto')
      .slice(0, 4);
    events.push({
      ...base,
      kind: 'community_spread',
      severity: 'notable',
      message: `"${after.phrase}" has crossed communities (${carriers.join(', ') || 'multiple'}).`,
    });
  }

  const firstCrypto =
    after.timeline.firstCryptoSignalAt !== undefined &&
    before?.timeline.firstCryptoSignalAt === undefined;
  if (firstCrypto) {
    events.push({
      ...base,
      kind: 'crypto_awareness',
      severity: 'alert',
      message: `Crypto accounts have started talking about "${after.phrase}".`,
    });
  } else if (crossed(before?.cryptoAwareness.score, after.cryptoAwareness.score, AWARENESS_CROSSING)) {
    events.push({
      ...base,
      kind: 'crypto_awareness',
      severity: 'alert',
      message: `Crypto awareness of "${after.phrase}" is rising — the early window is closing.`,
    });
  }

  const beforeTokens = before?.tokens.length ?? 0;
  if (after.tokens.length > beforeTokens) {
    const newest = after.tokens[0];
    events.push({
      ...base,
      kind: 'token_detected',
      severity: 'alert',
      message: newest
        ? `Token found for "${after.phrase}": $${newest.token.symbol || newest.token.address.slice(0, 6)} on ${newest.token.chain} (${Math.round(newest.confidence * 100)}% match).`
        : `A token matching "${after.phrase}" appeared.`,
    });
  }

  const beforeLiquidity = Math.max(0, ...(before?.tokens.map((t) => t.totalLiquidityUsd) ?? [0]));
  const afterLiquidity = Math.max(0, ...after.tokens.map((t) => t.totalLiquidityUsd), 0);
  if (crossed(beforeLiquidity, afterLiquidity, REAL_LIQUIDITY_USD)) {
    events.push({
      ...base,
      kind: 'liquidity',
      severity: 'notable',
      message: `"${after.phrase}" now has ${formatUsd(afterLiquidity)} of pooled liquidity.`,
    });
  }

  if (after.stage === 'SATURATED' && before?.stage !== 'SATURATED') {
    events.push({
      ...base,
      kind: 'saturated',
      severity: 'info',
      message: `"${after.phrase}" is saturated — the trade is crowded.`,
    });
  }

  return events;
}

/** Does this trend match a user's threshold rule? Used by the watchlist API. */
export function matchesRule(
  trend: EvaluatedTrend,
  rule: { kind: string; threshold?: number | null; slug?: string | null },
): boolean {
  if (rule.slug && rule.slug !== trend.slug) return false;
  const threshold = rule.threshold ?? 0;
  switch (rule.kind) {
    case 'early_score':
      return trend.earlyScore.total >= threshold;
    case 'velocity':
      return (trend.socialVelocityPct ?? -Infinity) >= threshold;
    case 'spread':
      return trend.communitySpread.score >= threshold;
    case 'tokenized':
      return trend.tokens.length > 0;
    case 'crypto_entering':
      return trend.stage === 'CRYPTO_ENTERING' || trend.stage === 'TOKENIZED';
    default:
      return false;
  }
}
