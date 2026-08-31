import { describe, expect, it } from 'vitest';
import { boolParam, fail, intParam, json, numParam, ok, strParam } from './api';

describe('intParam', () => {
  it('falls back to the default for absent or unusable input', () => {
    expect(intParam(null, 25)).toBe(25);
    expect(intParam('', 25)).toBe(25);
    expect(intParam('   ', 25)).toBe(25);
    expect(intParam('abc', 25)).toBe(25);
  });

  it('clamps into the allowed range instead of rejecting', () => {
    expect(intParam('500', 25, { min: 1, max: 100 })).toBe(100);
    expect(intParam('-5', 25, { min: 1, max: 100 })).toBe(1);
    expect(intParam('42', 25, { min: 1, max: 100 })).toBe(42);
  });

  it('never returns a negative count by default', () => {
    expect(intParam('-9', 10)).toBe(0);
  });

  it('takes the leading integer of a mixed value', () => {
    expect(intParam('20abc', 5, { max: 100 })).toBe(20);
  });
});

describe('numParam', () => {
  it('is undefined rather than zero when absent', () => {
    expect(numParam(null)).toBeUndefined();
    expect(numParam('')).toBeUndefined();
    expect(numParam('abc')).toBeUndefined();
  });

  it('accepts decimals and negatives', () => {
    expect(numParam('72.5')).toBe(72.5);
    expect(numParam('-0.25')).toBe(-0.25);
  });

  it('rejects a non-finite value', () => {
    expect(numParam('Infinity')).toBeUndefined();
    expect(numParam('NaN')).toBeUndefined();
  });
});

describe('boolParam', () => {
  it('accepts the usual truthy spellings, case-insensitively', () => {
    for (const raw of ['1', 'true', 'TRUE', 'yes', 'on', ' on ']) {
      expect(boolParam(raw)).toBe(true);
    }
  });

  it('treats absence and anything else as false', () => {
    for (const raw of [null, '', '0', 'false', 'no', 'maybe']) {
      expect(boolParam(raw)).toBe(false);
    }
  });
});

describe('strParam', () => {
  it('trims, and reports an empty string as absent', () => {
    expect(strParam('  moo deng  ')).toBe('moo deng');
    expect(strParam('   ')).toBeUndefined();
    expect(strParam(null)).toBeUndefined();
  });

  it('truncates to the cap so a query cannot be used as a payload', () => {
    expect(strParam('x'.repeat(500))).toHaveLength(120);
    expect(strParam('abcdef', 3)).toBe('abc');
  });
});

describe('responses', () => {
  it('never allows a response to be cached', async () => {
    const res = json({ a: 1 });
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0, must-revalidate');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ a: 1 });
  });

  it('stamps every success with a freshness timestamp', async () => {
    const before = Date.now();
    const body = (await ok({ trends: [] }).json()) as { ok: boolean; generatedAt: number };
    expect(body.ok).toBe(true);
    expect(body.generatedAt).toBeGreaterThanOrEqual(before);
  });

  it('marks failures as not ok and keeps the status', async () => {
    const res = fail(404, 'no such trend', { hint: 'try /api/trends' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: 'no such trend', hint: 'try /api/trends' });
  });
});
