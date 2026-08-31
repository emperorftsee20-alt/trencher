import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorMessage, logger } from './logger';

/** Capture one emitted line as the parsed JSON object. */
function capture(fn: () => void, stream: 'log' | 'warn' | 'error' = 'log'): Record<string, unknown> {
  const spy = vi.spyOn(console, stream).mockImplementation(() => {});
  try {
    fn();
    expect(spy).toHaveBeenCalledTimes(1);
    return JSON.parse(spy.mock.calls[0]?.[0] as string) as Record<string, unknown>;
  } finally {
    spy.mockRestore();
  }
}

function meta(line: Record<string, unknown>): Record<string, unknown> {
  return line.meta as Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('logger', () => {
  it('emits one JSON line with scope, level and timestamp', () => {
    const line = capture(() => logger('scanner').info('phase complete'));
    expect(line.level).toBe('info');
    expect(line.scope).toBe('scanner');
    expect(line.message).toBe('phase complete');
    expect(typeof line.t).toBe('string');
    expect(line.meta).toBeUndefined();
  });

  it('sends warnings and errors to their own streams', () => {
    expect(capture(() => logger('x').warn('careful'), 'warn').level).toBe('warn');
    expect(capture(() => logger('x').error('broken'), 'error').level).toBe('error');
  });

  it('namespaces a child scope', () => {
    expect(capture(() => logger('dex').child('raydium').info('ok')).scope).toBe('dex:raydium');
  });

  it('drops debug below the default threshold instead of emitting it', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    logger('x').debug('noise');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('redaction', () => {
  it('never logs a credential value', () => {
    const line = capture(() =>
      logger('http').info('request', {
        apiKey: 'xai-secret',
        X_BEARER_TOKEN: 'AAAA',
        authorization: 'Bearer abc',
        password: 'hunter2',
        privateKey: '0xdead',
      }),
    );
    const values = Object.values(meta(line));
    expect(values.every((v) => v === '[redacted]')).toBe(true);
    expect(JSON.stringify(line)).not.toContain('xai-secret');
    expect(JSON.stringify(line)).not.toContain('hunter2');
  });

  it('redacts nested credentials too', () => {
    const line = capture(() =>
      logger('http').info('request', { context: { headers: { authorization: 'Bearer abc' } } }),
    );
    const context = meta(line).context as { headers: Record<string, unknown> };
    expect(context.headers.authorization).toBe('[redacted]');
  });

  it('keeps numeric counters whose names merely contain a secret-ish word', () => {
    // `tokens` and `withTokens` are market stats, not credentials.
    const line = capture(() =>
      logger('scanner').info('phase complete', { phase: 'market', scanned: 4, withTokens: 2, tokens: 3 }),
    );
    expect(meta(line)).toEqual({ phase: 'market', scanned: 4, withTokens: 2, tokens: 3 });
  });

  it('still redacts a string value under a counter-like name', () => {
    const line = capture(() => logger('scanner').info('x', { token: 'secret-value' }));
    expect(meta(line).token).toBe('[redacted]');
  });

  it('truncates long arrays and deep objects rather than dumping them', () => {
    const line = capture(() =>
      logger('x').info('big', {
        list: Array.from({ length: 50 }, (_, i) => i),
        deep: { a: { b: { c: { d: { e: 'bottom' } } } } },
      }),
    );
    expect(meta(line).list as number[]).toHaveLength(20);
    expect(JSON.stringify(meta(line).deep)).toContain('[deep]');
  });
});

describe('errorMessage', () => {
  it('unwraps an Error, passes a string through, and serialises anything else', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('plain')).toBe('plain');
    expect(errorMessage({ status: 429 })).toBe('{"status":429}');
  });

  it('never throws on an unserialisable value', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(typeof errorMessage(circular)).toBe('string');
  });
});
