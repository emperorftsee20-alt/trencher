import { describe, expect, it } from 'vitest';
import { buildQuery, looksCryptoNative } from './xapi';

describe('buildQuery', () => {
  it('ORs the terms and always excludes retweets', () => {
    const query = buildQuery(['moodeng', 'hippo']);
    expect(query).toBe('(moodeng OR hippo) -is:retweet');
  });

  it('quotes multi-word terms so they match as phrases', () => {
    expect(buildQuery(['very demure'])).toBe('("very demure") -is:retweet');
  });

  it('passes hashtags and cashtags through untouched', () => {
    expect(buildQuery(['#moodeng', '$MOODENG'])).toBe('(#moodeng OR $MOODENG) -is:retweet');
  });

  it('strips quotes and parens that would break the query grammar', () => {
    expect(buildQuery(['"moo (deng)"'])).toBe('("moo deng") -is:retweet');
  });

  it('dedupes case-insensitively, keeping the first spelling', () => {
    expect(buildQuery(['MooDeng', 'moodeng', 'MOODENG'])).toBe('(MooDeng) -is:retweet');
  });

  it('drops single-character terms', () => {
    expect(buildQuery(['a', 'moodeng'])).toBe('(moodeng) -is:retweet');
  });

  it('returns an empty query when nothing is usable, rather than a query matching everything', () => {
    expect(buildQuery([])).toBe('');
    expect(buildQuery(['a', ' ', 'b'])).toBe('');
  });

  it('stays inside the API length limit by dropping trailing terms', () => {
    const terms = Array.from({ length: 40 }, (_, i) => `term${i}`.padEnd(30, 'x'));
    const query = buildQuery(terms);
    expect(query.length).toBeLessThanOrEqual(480);
    expect(query.endsWith(' -is:retweet')).toBe(true);
    // Some terms made it, but not all of them.
    expect(query).toContain('term0');
    expect(query).not.toContain('term39');
  });
});

describe('looksCryptoNative', () => {
  it('agrees with the shared crypto-mention rule', () => {
    expect(looksCryptoNative('someone will tokenize this on solana')).toBe(true);
    expect(looksCryptoNative('the hippo is adorable')).toBe(false);
  });
});
