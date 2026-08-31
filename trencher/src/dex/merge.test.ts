import { describe, expect, it } from 'vitest';
import type { NormalizedMarket, NormalizedToken } from '../lib/types';
import { aggregateMarkets, chainOf, dedupeMarkets, groupByToken } from './merge';

function token(overrides: Partial<NormalizedToken> = {}): NormalizedToken {
  return {
    chain: 'solana',
    address: 'MoOdEnG1111111111111111111111111111111111111',
    symbol: 'MOODENG',
    name: 'Moo Deng',
    ...overrides,
  };
}

function market(overrides: Partial<NormalizedMarket> = {}): NormalizedMarket {
  return {
    chain: 'solana',
    dex: 'raydium',
    pairAddress: 'PooL1111111111111111111111111111111111111111',
    baseToken: token(),
    quoteSymbol: 'SOL',
    source: 'dexscreener',
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

describe('dedupeMarkets', () => {
  it('collapses the same pool reported by two aggregators', () => {
    const rows = dedupeMarkets([
      market({ source: 'dexscreener', liquidityUsd: 50_000, volume1h: 1_000 }),
      market({ source: 'geckoterminal', liquidityUsd: 50_000, volume1h: 1_000 }),
    ]);
    expect(rows).toHaveLength(1);
    // The whole point: liquidity must not become 100k.
    expect(rows[0]?.liquidityUsd).toBe(50_000);
  });

  it('matches pool addresses case-insensitively', () => {
    const rows = dedupeMarkets([
      market({ chain: 'base', pairAddress: '0xABCDEF', source: 'dexscreener' }),
      market({ chain: 'base', pairAddress: '0xabcdef', source: 'geckoterminal' }),
    ]);
    expect(rows).toHaveLength(1);
  });

  it('keeps rows for different pools of the same token', () => {
    const rows = dedupeMarkets([
      market({ pairAddress: 'PoolA', dex: 'raydium', liquidityUsd: 10_000 }),
      market({ pairAddress: 'PoolB', dex: 'orca', liquidityUsd: 4_000 }),
    ]);
    expect(rows).toHaveLength(2);
  });

  it('fills missing fields from the less complete row instead of discarding it', () => {
    const rows = dedupeMarkets([
      market({ source: 'dexscreener', liquidityUsd: 50_000, volume1h: 1_000, buys1h: 12 }),
      market({ source: 'geckoterminal', liquidityUsd: 50_000, fdvUsd: 900_000 }),
    ]);
    const merged = rows[0];
    expect(merged?.buys1h).toBe(12);
    expect(merged?.fdvUsd).toBe(900_000);
    expect(merged?.source).toBe('dexscreener+geckoterminal');
  });

  it('does not let an undefined field from the richer row erase a known value', () => {
    const rows = dedupeMarkets([
      market({ source: 'rich', liquidityUsd: 1, volume1h: 2, volume24h: 3, buys1h: 4, sells1h: 5 }),
      market({ source: 'thin', priceUsd: 0.42 }),
    ]);
    expect(rows[0]?.priceUsd).toBe(0.42);
  });

  it('merges the token object too, keeping metadata only one source has', () => {
    const rows = dedupeMarkets([
      market({
        source: 'dexscreener',
        liquidityUsd: 10,
        volume1h: 1,
        baseToken: token({ imageUrl: 'https://img.example/moodeng.png' }),
      }),
      market({ source: 'geckoterminal', baseToken: token({ decimals: 6 }) }),
    ]);
    expect(rows[0]?.baseToken.imageUrl).toBe('https://img.example/moodeng.png');
    expect(rows[0]?.baseToken.decimals).toBe(6);
  });

  it('keeps a single source name unchanged when both rows agree', () => {
    const rows = dedupeMarkets([
      market({ source: 'dexscreener', liquidityUsd: 5 }),
      market({ source: 'dexscreener', volume1h: 5 }),
    ]);
    expect(rows[0]?.source).toBe('dexscreener');
  });
});

describe('aggregateMarkets', () => {
  it('sums flow, counts venues, and prices from the deepest pool', () => {
    const agg = aggregateMarkets([
      market({ dex: 'raydium', liquidityUsd: 100_000, volume1h: 5_000, volume24h: 50_000, buys1h: 10, sells1h: 4, priceUsd: 1.0, pairCreatedAt: 2_000 }),
      market({ dex: 'orca', liquidityUsd: 5_000, volume1h: 500, volume24h: 4_000, buys1h: 2, sells1h: 1, priceUsd: 1.4, pairCreatedAt: 1_000 }),
    ]);
    expect(agg.totalLiquidityUsd).toBe(105_000);
    expect(agg.totalVolume1h).toBe(5_500);
    expect(agg.totalVolume24h).toBe(54_000);
    expect(agg.buys1h).toBe(12);
    expect(agg.sells1h).toBe(5);
    expect(agg.dexCount).toBe(2);
    // A thin pool quoting 1.4 must not set the price.
    expect(agg.bestPriceUsd).toBe(1.0);
    expect(agg.firstPairCreatedAt).toBe(1_000);
  });

  it('reports zeros and no price for an empty set', () => {
    const agg = aggregateMarkets([]);
    expect(agg.totalLiquidityUsd).toBe(0);
    expect(agg.dexCount).toBe(0);
    expect(agg.bestPriceUsd).toBeUndefined();
    expect(agg.firstPairCreatedAt).toBeUndefined();
  });

  it('counts one venue when the same dex runs two pools', () => {
    const agg = aggregateMarkets([
      market({ dex: 'raydium', pairAddress: 'A', liquidityUsd: 1 }),
      market({ dex: 'raydium', pairAddress: 'B', liquidityUsd: 1 }),
    ]);
    expect(agg.dexCount).toBe(1);
  });
});

describe('groupByToken', () => {
  it('groups pools by chain and token address', () => {
    const grouped = groupByToken([
      market({ pairAddress: 'A' }),
      market({ pairAddress: 'B' }),
      market({ chain: 'base', pairAddress: 'C', baseToken: token({ chain: 'base', address: '0xdead' }) }),
    ]);
    expect(grouped.size).toBe(2);
    expect(grouped.get('base:0xdead')).toHaveLength(1);
    expect(chainOf('base:0xdead')).toBe('base');
  });
});
