import { describe, expect, it } from 'vitest';
import {
  alphanum,
  clamp,
  editDistance,
  formatAge,
  formatCount,
  formatPct,
  formatUsd,
  growthToScore,
  magnitudeToScore,
  num,
  pctChange,
  shortAddress,
  similarity,
  slugify,
  sum,
  tokenizeWords,
  unique,
} from './util';

describe('numeric helpers', () => {
  it('clamps non-finite input to the floor rather than propagating NaN', () => {
    expect(clamp(Number.NaN)).toBe(0);
    expect(clamp(150)).toBe(100);
    expect(clamp(-5, -10, 10)).toBe(-5);
  });

  it('parses numbers only from usable input', () => {
    expect(num('12.5')).toBe(12.5);
    expect(num('')).toBeUndefined();
    expect(num('abc')).toBeUndefined();
    expect(num(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(num(null)).toBeUndefined();
  });

  it('treats missing values as zero when summing', () => {
    expect(sum([1, undefined, 2])).toBe(3);
  });

  describe('pctChange', () => {
    it('measures growth against the baseline', () => {
      expect(pctChange(100, 150)).toBe(50);
      expect(pctChange(100, 50)).toBe(-50);
    });

    it('refuses to invent a percentage without a baseline', () => {
      // Growth from zero is infinite, not 100% — the caller must handle absence.
      expect(pctChange(0, 10)).toBeUndefined();
      expect(pctChange(0, 0)).toBe(0);
      expect(pctChange(undefined, 10)).toBeUndefined();
      expect(pctChange(10, undefined)).toBeUndefined();
    });
  });

  it('maps growth onto 0..100 with the half point scoring 50', () => {
    expect(growthToScore(120, 120)).toBeCloseTo(50, 6);
    expect(growthToScore(0)).toBe(0);
    expect(growthToScore(-30)).toBe(0);
    expect(growthToScore(undefined)).toBeUndefined();
    expect(growthToScore(1_000_000, 120)).toBeLessThanOrEqual(100);
  });

  it('scores magnitude logarithmically', () => {
    expect(magnitudeToScore(20_000, 20_000)).toBeCloseTo(100, 6);
    expect(magnitudeToScore(0, 20_000)).toBe(0);
    expect(magnitudeToScore(undefined, 20_000)).toBeUndefined();
    const small = magnitudeToScore(100, 20_000) as number;
    const large = magnitudeToScore(10_000, 20_000) as number;
    expect(small).toBeLessThan(large);
  });
});

describe('text helpers', () => {
  it('slugifies to a stable key', () => {
    expect(slugify('  Very Demure, Very Mindful!  ')).toBe('very-demure-very-mindful');
    expect(slugify('Café Racer')).toBe('cafe-racer');
    expect(slugify('$WIF/USDC')).toBe('wif-usdc');
  });

  it('strips punctuation for ticker comparison', () => {
    expect(alphanum('$WIF-2.0')).toBe('wif20');
  });

  it('drops stopwords and single characters when tokenizing', () => {
    expect(tokenizeWords('the Moo Deng meme coin')).toEqual(['moo', 'deng']);
  });

  it('computes edit distance symmetrically', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('sitting', 'kitten')).toBe(3);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('same', 'same')).toBe(0);
  });

  it('derives similarity from distance', () => {
    expect(similarity('', '')).toBe(1);
    expect(similarity('moodeng', 'moodeng')).toBe(1);
    expect(similarity('moodeng', 'moodang')).toBeCloseTo(1 - 1 / 7, 6);
  });

  it('keeps the first occurrence when deduping', () => {
    const items = [{ id: 'A' }, { id: 'a' }, { id: 'b' }];
    expect(unique(items, (i) => i.id.toLowerCase())).toEqual([{ id: 'A' }, { id: 'b' }]);
  });

  it('shortens long addresses only', () => {
    expect(shortAddress('0x1234')).toBe('0x1234');
    expect(shortAddress('0x1234567890abcdef1234')).toBe('0x1234…1234');
  });
});

describe('display formatting', () => {
  it('never renders a missing number as zero', () => {
    expect(formatUsd(undefined)).toBe('—');
    expect(formatPct(undefined)).toBe('—');
    expect(formatCount(undefined)).toBe('—');
    expect(formatAge(undefined)).toBe('—');
    expect(formatUsd(Number.NaN)).toBe('—');
  });

  it('scales currency by magnitude', () => {
    expect(formatUsd(0)).toBe('$0');
    expect(formatUsd(12.3456)).toBe('$12.35');
    expect(formatUsd(1_500)).toBe('$1.5K');
    expect(formatUsd(2_400_000)).toBe('$2.40M');
    expect(formatUsd(3_000_000_000)).toBe('$3.00B');
    expect(formatUsd(0.00001234)).toBe('$0.0000123');
  });

  it('signs percentages so direction is unmistakable', () => {
    expect(formatPct(12.34)).toBe('+12.3%');
    expect(formatPct(-12.34)).toBe('-12.3%');
    expect(formatPct(0)).toBe('0.0%');
  });

  it('formats counts and durations compactly', () => {
    expect(formatCount(999)).toBe('999');
    expect(formatCount(1_500)).toBe('1.5K');
    expect(formatCount(2_500_000)).toBe('2.5M');
    expect(formatAge(45_000)).toBe('45s');
    expect(formatAge(90_000)).toBe('1m');
    expect(formatAge(3 * 3_600_000 + 600_000)).toBe('3h 10m');
    expect(formatAge(5 * 86_400_000)).toBe('5d');
    expect(formatAge(-1)).toBe('—');
  });
});
