import { describe, expect, it } from 'vitest';
import type { NormalizedMarket, NormalizedToken } from '../lib/types';
import { MIN_CONFIDENCE, buildTokenMatch, matchConfidence, searchTerms } from './resolve';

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

describe('matchConfidence', () => {
  it('scores an exact ticker highest', () => {
    const { confidence, reasons } = matchConfidence(['moodeng'], token());
    expect(confidence).toBe(0.95);
    expect(reasons[0]).toContain('exactly');
  });

  it('scores an exact name below an exact ticker', () => {
    const byName = matchConfidence(['moo deng'], token({ symbol: 'HIPPO' }));
    expect(byName.confidence).toBe(0.9);
    expect(byName.confidence).toBeLessThan(matchConfidence(['moodeng'], token()).confidence);
  });

  it('ignores terms too short to identify anything', () => {
    // "ai" would otherwise match half of Solana.
    expect(matchConfidence(['ai'], token({ symbol: 'AI', name: 'AI' })).confidence).toBe(0);
  });

  it('gives nothing for an unrelated token', () => {
    const { confidence, reasons } = matchConfidence(['moodeng'], token({ symbol: 'BONK', name: 'Bonk' }));
    expect(confidence).toBe(0);
    expect(reasons).toEqual([]);
  });

  it('accepts a near ticker miss but ranks it below an exact hit', () => {
    const near = matchConfidence(['moodeng'], token({ symbol: 'MOODENGG' }));
    expect(near.confidence).toBeGreaterThan(0);
    expect(near.confidence).toBeLessThan(0.95);
  });

  it('matches a multi-word phrase covered by the token name', () => {
    const { confidence } = matchConfidence(
      ['very demure very mindful'],
      token({ symbol: 'DEMURE', name: 'very demure very mindful' }),
    );
    expect(confidence).toBe(0.9);
  });

  it('adds a small bonus when the token links back to the phrase', () => {
    const plain = matchConfidence(['hawk tuah'], token({ symbol: 'HTUAH', name: 'Hawk Girl' }));
    const linked = matchConfidence(
      ['hawk tuah'],
      token({
        symbol: 'HTUAH',
        name: 'Hawk Girl',
        socials: [{ type: 'twitter', url: 'https://x.com/hawktuah' }],
      }),
    );
    expect(linked.confidence).toBeGreaterThan(plain.confidence);
  });

  it('never exceeds 0.99, so nothing reads as certainty', () => {
    const { confidence } = matchConfidence(
      ['moodeng'],
      token({ websites: ['https://moodeng.xyz'] }),
    );
    expect(confidence).toBeLessThanOrEqual(0.99);
  });
});

describe('buildTokenMatch', () => {
  it('returns undefined below the confidence floor', () => {
    const match = buildTokenMatch(['moodeng'], [market({ baseToken: token({ symbol: 'BONK', name: 'Bonk' }) })]);
    expect(match).toBeUndefined();
  });

  it('returns undefined when there are no pools at all', () => {
    expect(buildTokenMatch(['moodeng'], [])).toBeUndefined();
  });

  it('aggregates deduped pools and sorts them by depth', () => {
    const match = buildTokenMatch(['moodeng'], [
      market({ pairAddress: 'A', dex: 'orca', liquidityUsd: 5_000, volume1h: 100 }),
      market({ pairAddress: 'B', dex: 'raydium', liquidityUsd: 90_000, volume1h: 4_000 }),
      // Same pool as B, reported by the other aggregator.
      market({ pairAddress: 'B', dex: 'raydium', liquidityUsd: 90_000, source: 'geckoterminal' }),
    ]);
    expect(match?.confidence).toBe(0.95);
    expect(match?.totalLiquidityUsd).toBe(95_000);
    expect(match?.dexCount).toBe(2);
    expect(match?.markets[0]?.pairAddress).toBe('B');
    expect(match?.confidence).toBeGreaterThanOrEqual(MIN_CONFIDENCE);
  });

  it('prefers the richest token metadata across pools', () => {
    const match = buildTokenMatch(['moodeng'], [
      market({ pairAddress: 'A', baseToken: token({ symbol: '', name: '' }), liquidityUsd: 1 }),
      market({ pairAddress: 'B', baseToken: token({ imageUrl: 'https://img/x.png' }) }),
    ]);
    expect(match?.token.symbol).toBe('MOODENG');
    expect(match?.token.imageUrl).toBe('https://img/x.png');
  });

  it('reports age from the oldest pool', () => {
    const created = Date.now() - 3_600_000;
    const match = buildTokenMatch(['moodeng'], [market({ pairCreatedAt: created })]);
    expect(match?.ageMs).toBeGreaterThanOrEqual(3_600_000);
  });
});

describe('searchTerms', () => {
  it('dedupes case-insensitively and caps the list', () => {
    expect(
      searchTerms({
        phrase: 'Moo Deng',
        aliases: ['moo deng', 'MOODENG', 'hippo', 'baby hippo', 'deng', 'sixth', 'seventh'],
      }),
    ).toEqual(['Moo Deng', 'MOODENG', 'hippo', 'baby hippo', 'deng']);
  });

  it('drops terms with too few usable characters', () => {
    expect(searchTerms({ phrase: 'ai', aliases: ['$$', 'gm'] })).toEqual([]);
  });
});
