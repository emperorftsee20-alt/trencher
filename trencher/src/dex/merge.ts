/**
 * Market merging.
 *
 * Both aggregators index the same pools, so naive concatenation double-counts
 * liquidity and volume. Everything downstream of a provider call goes through
 * `dedupeMarkets` first, keyed on chain + pair address.
 */

import type { ChainId, NormalizedMarket } from '../lib/types';

/** How many of the interesting numeric fields a row actually carries. */
function completeness(m: NormalizedMarket): number {
  const fields = [
    m.priceUsd,
    m.liquidityUsd,
    m.volume5m,
    m.volume1h,
    m.volume24h,
    m.marketCapUsd,
    m.fdvUsd,
    m.buys1h,
    m.sells1h,
    m.pairCreatedAt,
  ];
  return fields.filter((v) => v !== undefined).length;
}

function pairKey(m: NormalizedMarket): string {
  return `${m.chain}:${m.pairAddress.toLowerCase()}`;
}

/**
 * One row per pool. When two sources describe the same pool the more complete
 * row wins, and any field it is missing is filled from the other — a merge, not
 * a discard, because DexScreener and GeckoTerminal each report things the other
 * does not.
 */
export function dedupeMarkets(markets: NormalizedMarket[]): NormalizedMarket[] {
  const byPair = new Map<string, NormalizedMarket>();
  for (const market of markets) {
    const key = pairKey(market);
    const existing = byPair.get(key);
    if (!existing) {
      byPair.set(key, market);
      continue;
    }
    const [primary, secondary] =
      completeness(market) > completeness(existing) ? [market, existing] : [existing, market];
    byPair.set(key, {
      ...secondary,
      ...Object.fromEntries(Object.entries(primary).filter(([, v]) => v !== undefined)),
      baseToken: {
        ...secondary.baseToken,
        ...Object.fromEntries(
          Object.entries(primary.baseToken).filter(([, v]) => v !== undefined),
        ),
      },
      source: primary.source === secondary.source ? primary.source : `${primary.source}+${secondary.source}`,
    } as NormalizedMarket);
  }
  return [...byPair.values()];
}

export interface MarketAggregate {
  totalLiquidityUsd: number;
  totalVolume1h: number;
  totalVolume24h: number;
  buys1h: number;
  sells1h: number;
  dexCount: number;
  /** Oldest pool creation time seen — the token's on-chain age. */
  firstPairCreatedAt?: number;
  bestPriceUsd?: number;
}

export function aggregateMarkets(markets: NormalizedMarket[]): MarketAggregate {
  let totalLiquidityUsd = 0;
  let totalVolume1h = 0;
  let totalVolume24h = 0;
  let buys1h = 0;
  let sells1h = 0;
  const dexes = new Set<string>();
  let firstPairCreatedAt: number | undefined;
  let deepest = -1;
  let bestPriceUsd: number | undefined;

  for (const m of markets) {
    totalLiquidityUsd += m.liquidityUsd ?? 0;
    totalVolume1h += m.volume1h ?? 0;
    totalVolume24h += m.volume24h ?? 0;
    buys1h += m.buys1h ?? 0;
    sells1h += m.sells1h ?? 0;
    dexes.add(m.dex);
    if (m.pairCreatedAt !== undefined) {
      firstPairCreatedAt =
        firstPairCreatedAt === undefined ? m.pairCreatedAt : Math.min(firstPairCreatedAt, m.pairCreatedAt);
    }
    // Price is taken from the deepest pool: thin pools quote nonsense.
    const liquidity = m.liquidityUsd ?? 0;
    if (m.priceUsd !== undefined && liquidity > deepest) {
      deepest = liquidity;
      bestPriceUsd = m.priceUsd;
    }
  }

  return {
    totalLiquidityUsd,
    totalVolume1h,
    totalVolume24h,
    buys1h,
    sells1h,
    dexCount: dexes.size,
    firstPairCreatedAt,
    bestPriceUsd,
  };
}

export function groupByToken(markets: NormalizedMarket[]): Map<string, NormalizedMarket[]> {
  const out = new Map<string, NormalizedMarket[]>();
  for (const m of markets) {
    const key = `${m.chain}:${m.baseToken.address}`;
    const list = out.get(key);
    if (list) list.push(m);
    else out.set(key, [m]);
  }
  return out;
}

export function chainOf(key: string): ChainId {
  return key.split(':')[0] as ChainId;
}
