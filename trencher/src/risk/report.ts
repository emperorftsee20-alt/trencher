/**
 * Risk signals, derived from market data we already have.
 *
 * This is explicitly not a safety audit: there is no bytecode analysis, no
 * holder-distribution check and no honeypot simulation here, so the report can
 * never say "safe". `overall` is the worst signal observed, and the absence of
 * signals is reported as `UNKNOWN`, not `LOW`.
 */

import type { RiskLevel, RiskReport, RiskSignal, TokenMatch } from '../lib/types';
import { formatUsd } from '../lib/util';

const ORDER: Record<RiskLevel, number> = { UNKNOWN: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };

function worst(levels: RiskLevel[]): RiskLevel {
  return levels.reduce<RiskLevel>((acc, l) => (ORDER[l] > ORDER[acc] ? l : acc), 'UNKNOWN');
}

const THIN_LIQUIDITY_USD = 10_000;
const VERY_THIN_LIQUIDITY_USD = 2_000;
const YOUNG_MS = 30 * 60_000;
const FDV_TO_LIQUIDITY_HIGH = 100;

export function assessToken(match: TokenMatch): RiskReport {
  const signals: RiskSignal[] = [];
  const markets = match.markets;
  const deepest = markets[0];

  if (match.totalLiquidityUsd < VERY_THIN_LIQUIDITY_USD) {
    signals.push({
      key: 'liquidity',
      label: 'Liquidity',
      level: 'HIGH',
      detail: `Only ${formatUsd(match.totalLiquidityUsd)} pooled — exiting a position moves the price against you.`,
    });
  } else if (match.totalLiquidityUsd < THIN_LIQUIDITY_USD) {
    signals.push({
      key: 'liquidity',
      label: 'Liquidity',
      level: 'MEDIUM',
      detail: `${formatUsd(match.totalLiquidityUsd)} pooled across ${match.dexCount} venue(s).`,
    });
  } else {
    signals.push({
      key: 'liquidity',
      label: 'Liquidity',
      level: 'LOW',
      detail: `${formatUsd(match.totalLiquidityUsd)} pooled across ${match.dexCount} venue(s).`,
    });
  }

  if (match.dexCount <= 1) {
    signals.push({
      key: 'venues',
      label: 'Venue concentration',
      level: 'MEDIUM',
      detail: 'All liquidity sits in a single pool; a single LP action can remove the market.',
    });
  }

  const trades = match.buys1h + match.sells1h;
  if (trades >= 10 && match.sells1h === 0) {
    signals.push({
      key: 'sells',
      label: 'No sells observed',
      level: 'HIGH',
      detail: `${match.buys1h} buys and zero sells in the last hour — consistent with a transfer restriction.`,
    });
  } else if (trades > 0 && match.buys1h / Math.max(1, trades) > 0.9 && trades >= 25) {
    signals.push({
      key: 'sells',
      label: 'Buy-only flow',
      level: 'MEDIUM',
      detail: `${Math.round((match.buys1h / trades) * 100)}% of trades are buys; verify a sell is possible before sizing up.`,
    });
  }

  if (match.ageMs !== undefined && match.ageMs < YOUNG_MS) {
    signals.push({
      key: 'age',
      label: 'Age',
      level: 'HIGH',
      detail: `Pool is ${Math.max(1, Math.round(match.ageMs / 60_000))} minutes old.`,
    });
  }

  const fdv = deepest?.fdvUsd ?? deepest?.marketCapUsd;
  if (fdv !== undefined && match.totalLiquidityUsd > 0) {
    const ratio = fdv / match.totalLiquidityUsd;
    if (ratio > FDV_TO_LIQUIDITY_HIGH) {
      signals.push({
        key: 'fdv',
        label: 'Valuation vs liquidity',
        level: 'HIGH',
        detail: `${formatUsd(fdv)} valuation against ${formatUsd(match.totalLiquidityUsd)} of real liquidity (${Math.round(ratio)}×).`,
      });
    }
  }

  const hasLinks = (match.token.websites?.length ?? 0) + (match.token.socials?.length ?? 0) > 0;
  if (!hasLinks) {
    signals.push({
      key: 'metadata',
      label: 'No published links',
      level: 'MEDIUM',
      detail: 'No website or social link attached to the token — nobody has claimed it publicly.',
    });
  }

  signals.push({
    key: 'scope',
    label: 'Checks not performed',
    level: 'UNKNOWN',
    detail:
      'No contract, mint-authority or holder-distribution analysis was run. Treat this as market-structure risk only.',
  });

  return {
    chain: match.token.chain,
    address: match.token.address,
    signals,
    overall: worst(signals.map((s) => s.level)),
    checkedAt: Date.now(),
  };
}

export function riskColor(level: RiskLevel): string {
  if (level === 'HIGH') return 'var(--danger)';
  if (level === 'MEDIUM') return 'var(--warn)';
  if (level === 'LOW') return 'var(--ok)';
  return 'var(--muted)';
}
