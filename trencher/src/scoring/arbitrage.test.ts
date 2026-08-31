import { describe, expect, it } from 'vitest';
import type { NormalizedMarket, NormalizedToken, TokenMatch } from '../lib/types';
import {
  GAS_USD,
  ROUND_TRIP_FEE_PCT,
  impactPct,
  probeSize,
  scanArbitrage,
  tokenArbitrage,
  viableSignals,
} from './arbitrage';

function token(overrides: Partial<NormalizedToken> = {}): NormalizedToken {
  return { chain: 'solana', address: 'MoOdEnG', symbol: 'MOODENG', name: 'Moo Deng', ...overrides };
}

function market(overrides: Partial<NormalizedMarket> = {}): NormalizedMarket {
  return {
    chain: 'solana',
    dex: 'raydium',
    pairAddress: 'PoolA',
    baseToken: token(),
    quoteSymbol: 'SOL',
    source: 'dexscreener',
    timestamp: 1_700_000_000_000,
    ...overrides,
  };
}

function match(markets: NormalizedMarket[], overrides: Partial<TokenMatch> = {}): TokenMatch {
  return {
    token: token(),
    markets,
    confidence: 0.9,
    reasons: [],
    totalLiquidityUsd: markets.reduce((a, m) => a + (m.liquidityUsd ?? 0), 0),
    totalVolume1h: 0,
    totalVolume24h: 0,
    buys1h: 0,
    sells1h: 0,
    dexCount: new Set(markets.map((m) => m.dex)).size,
    ...overrides,
  };
}

describe('probeSize', () => {
  it('scales with the thinner pool but stays inside sane bounds', () => {
    expect(probeSize(1_000_000)).toBe(5_000);
    expect(probeSize(100_000)).toBe(1_000);
    expect(probeSize(0)).toBe(100);
  });
});

describe('impactPct', () => {
  it('grows with size and shrinks with depth', () => {
    expect(impactPct(1_000, 1_000_000)).toBeLessThan(impactPct(10_000, 1_000_000));
    expect(impactPct(1_000, 1_000_000)).toBeLessThan(impactPct(1_000, 100_000));
  });

  it('treats an empty pool as total impact rather than dividing by zero', () => {
    expect(impactPct(1_000, 0)).toBe(100);
  });

  it('charges half the trade against half the reserve', () => {
    // size == depth ⇒ 50%.
    expect(impactPct(1_000, 2_000)).toBeCloseTo(50, 6);
  });
});

describe('tokenArbitrage', () => {
  it('needs two priced pools', () => {
    expect(tokenArbitrage(match([market({ priceUsd: 1, liquidityUsd: 100_000 })]))).toBeUndefined();
    expect(tokenArbitrage(match([]))).toBeUndefined();
  });

  it('ignores pools too thin to be quoting a real price', () => {
    const signal = tokenArbitrage(
      match([
        market({ pairAddress: 'A', priceUsd: 1, liquidityUsd: 500_000 }),
        market({ pairAddress: 'B', dex: 'orca', priceUsd: 3, liquidityUsd: 10 }),
      ]),
    );
    expect(signal).toBeUndefined();
  });

  it('ignores pools with no price at all', () => {
    expect(
      tokenArbitrage(
        match([
          market({ pairAddress: 'A', priceUsd: 1, liquidityUsd: 500_000 }),
          market({ pairAddress: 'B', dex: 'orca', liquidityUsd: 500_000 }),
        ]),
      ),
    ).toBeUndefined();
  });

  it('names the cheap and rich venue and measures the gross spread', () => {
    const signal = tokenArbitrage(
      match([
        market({ pairAddress: 'A', dex: 'raydium', priceUsd: 1.0, liquidityUsd: 1_000_000 }),
        market({ pairAddress: 'B', dex: 'orca', priceUsd: 1.1, liquidityUsd: 1_000_000 }),
      ]),
    );
    expect(signal?.cheapDex).toBe('raydium');
    expect(signal?.richDex).toBe('orca');
    expect(signal?.spreadPct).toBeCloseTo(10, 6);
    expect(signal?.limitingLiquidityUsd).toBe(1_000_000);
  });

  it('reports a negative edge when costs eat the spread, instead of hiding it', () => {
    const signal = tokenArbitrage(
      match([
        market({ pairAddress: 'A', dex: 'raydium', priceUsd: 1.0, liquidityUsd: 40_000 }),
        market({ pairAddress: 'B', dex: 'orca', priceUsd: 1.002, liquidityUsd: 40_000 }),
      ]),
    );
    expect(signal?.spreadPct).toBeGreaterThan(0);
    expect(signal?.netEdgePct).toBeLessThan(0);
    expect(signal?.note).toContain('eaten');
  });

  it('subtracts fees, both impacts and gas from the gross spread', () => {
    const liquidity = 1_000_000;
    const signal = tokenArbitrage(
      match([
        market({ pairAddress: 'A', dex: 'raydium', priceUsd: 1.0, liquidityUsd: liquidity }),
        market({ pairAddress: 'B', dex: 'orca', priceUsd: 1.1, liquidityUsd: liquidity }),
      ]),
    );
    const size = probeSize(liquidity);
    const expected =
      (signal?.spreadPct as number) -
      ROUND_TRIP_FEE_PCT -
      impactPct(size, liquidity) * 2 -
      (GAS_USD.solana / size) * 100;
    expect(signal?.netEdgePct).toBeCloseTo(expected, 9);
    expect(signal?.netEdgePct).toBeGreaterThan(0);
    expect(signal?.note).toContain('survives');
  });

  it('returns nothing when every pool quotes the same price', () => {
    expect(
      tokenArbitrage(
        match([
          market({ pairAddress: 'A', priceUsd: 1, liquidityUsd: 500_000 }),
          market({ pairAddress: 'B', dex: 'orca', priceUsd: 1, liquidityUsd: 500_000 }),
        ]),
      ),
    ).toBeUndefined();
  });

  it('falls back to a truncated address when the token has no symbol', () => {
    const signal = tokenArbitrage(
      match(
        [
          market({ pairAddress: 'A', priceUsd: 1, liquidityUsd: 500_000 }),
          market({ pairAddress: 'B', dex: 'orca', priceUsd: 1.2, liquidityUsd: 500_000 }),
        ],
        { token: token({ symbol: '' }) },
      ),
    );
    expect(signal?.symbol).toBe('MoOdEn');
  });
});

describe('scanArbitrage', () => {
  const wide = match([
    market({ pairAddress: 'A', dex: 'raydium', priceUsd: 1.0, liquidityUsd: 1_000_000 }),
    market({ pairAddress: 'B', dex: 'orca', priceUsd: 1.2, liquidityUsd: 1_000_000 }),
  ]);
  const narrow = match(
    [
      market({ pairAddress: 'C', dex: 'raydium', priceUsd: 1.0, liquidityUsd: 30_000 }),
      market({ pairAddress: 'D', dex: 'orca', priceUsd: 1.001, liquidityUsd: 30_000 }),
    ],
    { token: token({ address: 'OtHeR', symbol: 'OTHER' }) },
  );

  it('ranks by net edge, not by headline spread', () => {
    const signals = scanArbitrage([narrow, wide]);
    expect(signals).toHaveLength(2);
    expect(signals[0]?.symbol).toBe('MOODENG');
    expect(signals[0]?.netEdgePct).toBeGreaterThan(signals[1]?.netEdgePct as number);
  });

  it('drops tokens with nothing to compare', () => {
    expect(scanArbitrage([match([])])).toEqual([]);
  });
});

describe('viableSignals', () => {
  it('keeps only a strictly positive edge — break-even is not an opportunity', () => {
    const signals = scanArbitrage([
      match([
        market({ pairAddress: 'A', dex: 'raydium', priceUsd: 1.0, liquidityUsd: 30_000 }),
        market({ pairAddress: 'B', dex: 'orca', priceUsd: 1.001, liquidityUsd: 30_000 }),
      ]),
    ]);
    expect(signals).toHaveLength(1);
    expect(viableSignals(signals)).toEqual([]);
  });
});
