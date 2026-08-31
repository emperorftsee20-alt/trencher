/**
 * Shared plumbing for the route handlers.
 *
 * Two rules the API must never break: every response says how fresh it is
 * (`generatedAt`) and nothing is cached, because the store changes underneath
 * the process on every scanner tick. A stale-but-pretty dashboard is worse than
 * an honest empty one.
 */

import { ensureScanner } from '../pipeline/scanner';

const NO_STORE = 'no-store, max-age=0, must-revalidate';

/** Called by every handler: idempotent, so it costs nothing after the first. */
export function boot(): void {
  ensureScanner();
}

export function json(data: unknown, init?: { status?: number }): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status: init?.status ?? 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': NO_STORE },
  });
}

export function ok<T extends object>(data: T): Response {
  return json({ ok: true, generatedAt: Date.now(), ...data });
}

export function fail(status: number, error: string, extra?: object): Response {
  return json({ ok: false, error, ...extra }, { status });
}

export function intParam(
  raw: string | null,
  def: number,
  opts: { min?: number; max?: number } = {},
): number {
  if (raw === null || raw.trim() === '') return def;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(opts.max ?? Number.MAX_SAFE_INTEGER, Math.max(opts.min ?? 0, n));
}

export function numParam(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : undefined;
}

export function boolParam(raw: string | null): boolean {
  return raw !== null && ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

export function strParam(raw: string | null, maxLength = 120): string | undefined {
  const s = (raw ?? '').trim();
  return s === '' ? undefined : s.slice(0, maxLength);
}
