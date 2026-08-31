/**
 * Cross-DEX spread detection for a single token.
 *
 * The headline spread between two pools is almost always an illusion: it is
 * eaten by swap fees, price impact against the thinner pool, and gas. So the
 * only number that matters here is `netEdgePct`, and it is allowed to be
 * negative — most spreads are. Nothing is presented as an opportunity unless the
 * edge survives costs, mirroring the trading rule that P&L must be strictly
 * positive rather than merely above some dollar floor.
 *
 * This is analysis, not execution. No transaction is ever built here.
 */

import type { ArbitrageSignal, ChainId, NormalizedMarket, TokenMatch } from '../lib/types';
import { chainInfo } from '../chains/registry';

/** Round-trip swap fee assumption, in percent. Two hops at a typical AMM tier. */
export const ROUND_TRIP_FEE_PCT = 0.6;

/** Gas for the two swaps, in USD. Order of magnitude, per chain. */
export const GAS_USD: Record<ChainId, number> = {
  solana: 0.02,
  base: 0.05,
  robinhood: 0.05,
};

/** Pools thinner than this quote noise, not prices. */
const MIN_POOL_LIQUIDITY_USD = 2_500;

/** Trade size used to cost the spread: a small fraction of the thinner pool. */
export function probeSize(limitingLiquidityUsd: number): number {
  return Math.min(5_000, Math.max(100, limitingLiquidityUsd * 0.01));
}

/**
 * Constant-product price impact for one side, in percent. Uses half the reported
 * USD reserve as the quote-side depth, which is the convention DexScreener and
 * GeckoTerminal both report against.
 */
export function impactPct(sizeUsd: number, poolLiquidityUsd: number): number {
  if (poolLiquidityUsd <= 0) return 100;
  const depth = poolLiquidityUsd / 2;
  return (sizeUsd / (depth + sizeUsd)) * 100;
}

function priced(markets: NormalizedMarket[]): NormalizedMarket[] {
  return markets.filter(
    (m) =>
      m.priceUsd !== undefined &&
      m.priceUsd > 0 &&
      (m.liquidityUsd ?? 0) >= MIN_POOL_LIQUIDITY_USD,
  );
}

/** Best spread across the pools of one token, or undefined when there is none. */
export function tokenArbitrage(match: TokenMatch): ArbitrageSignal | undefined {
  const pools = priced(match.markets);
  if (pools.length < 2) return undefined;

  let cheap = pools[0] as NormalizedMarket;
  let rich = pools[0] as NormalizedMarket;
  for (const pool of pools) {
    if ((pool.priceUsd as number) < (cheap.priceUsd as number)) cheap = pool;
    if ((pool.priceUsd as number) > (rich.priceUsd as number)) rich = pool;
  }
  if (cheap.pairAddress === rich.pairAddress) return undefined;

  const cheapPriceUsd = cheap.priceUsd as number;
  const richPriceUsd = rich.priceUsd as number;
  const spreadPct = ((richPriceUsd - cheapPriceUsd) / cheapPriceUsd) * 100;

  const limitingLiquidityUsd = Math.min(cheap.liquidityUsd ?? 0, rich.liquidityUsd ?? 0);
  const size = probeSize(limitingLiquidityUsd);
  const impact = impactPct(size, cheap.liquidityUsd ?? 0) + impactPct(size, rich.liquidityUsd ?? 0);
  const gasPct = (GAS_USD[match.token.chain] / size) * 100;
  const netEdgePct = spreadPct - ROUND_TRIP_FEE_PCT - impact - gasPct;

  const note =
    netEdgePct > 0
      ? `${spreadPct.toFixed(2)}% gross survives ~${(ROUND_TRIP_FEE_PCT + impact + gasPct).toFixed(2)}% costs at a $${Math.round(size)} probe`
      : `${spreadPct.toFixed(2)}% gross is eaten by ~${(ROUND_TRIP_FEE_PCT + impact + gasPct).toFixed(2)}% in fees, impact and gas`;

  return {
    chain: match.token.chain,
    symbol: match.token.symbol || match.token.address.slice(0, 6),
    address: match.token.address,
    cheapDex: cheap.dex,
    cheapPriceUsd,
    richDex: rich.dex,
    richPriceUsd,
    spreadPct,
    limitingLiquidityUsd,
    netEdgePct,
    note,
  };
}

export function scanArbitrage(matches: TokenMatch[]): ArbitrageSignal[] {
  return matches
    .map(tokenArbitrage)
    .filter((s): s is ArbitrageSignal => s !== undefined)
    .sort((a, b) => b.netEdgePct - a.netEdgePct);
}

/** Only the spreads that actually clear their costs. */
export function viableSignals(signals: ArbitrageSignal[]): ArbitrageSignal[] {
  return signals.filter((s) => s.netEdgePct > 0);
}

export function explorerForSignal(signal: ArbitrageSignal): string {
  return `${chainInfo(signal.chain).explorer}/token/${signal.address}`;
}
