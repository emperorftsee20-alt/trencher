/**
 * The single outbound HTTP path for every provider adapter.
 *
 * Guarantees, in order: cache hit -> timeout-bounded fetch -> retry with
 * exponential backoff and jitter -> Zod validation -> health report. When every
 * attempt fails, a stale cache entry is returned if one exists (flagged as
 * stale) so a provider outage degrades the dashboard instead of emptying it.
 *
 * Nothing here ever fabricates a value: the failure result is `ok: false`.
 */

import type { z } from 'zod';
import { cacheGet, cacheSet } from './cache';
import { errorMessage, logger } from './logger';
import { reportFailure, reportSuccess } from './health';

const log = logger('http');

export interface FetchJsonOptions<T> {
  /** Provider id registered in the health registry. */
  provider: string;
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  schema?: z.ZodType<T>;
  /** Cache key; omit to bypass the cache entirely. */
  cacheKey?: string;
  cacheTtlSeconds?: number;
  /** Serve an expired cache entry when all attempts fail. Default true. */
  allowStale?: boolean;
  timeoutMs?: number;
  retries?: number;
  /** Label used in logs when the URL contains a secret path segment. */
  label?: string;
}

export type FetchResult<T> =
  | { ok: true; data: T; fromCache: boolean; stale: boolean; ageMs: number }
  | { ok: false; error: string; status?: number; rateLimited: boolean };

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504, 522, 524]);

function backoffMs(attempt: number, retryAfter?: number): number {
  if (retryAfter !== undefined && retryAfter > 0) return Math.min(retryAfter * 1000, 20_000);
  const base = Math.min(400 * 2 ** attempt, 8_000);
  return base + Math.random() * 250;
}

function parseRetryAfter(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const asNumber = Number(raw);
  if (Number.isFinite(asNumber)) return asNumber;
  const asDate = Date.parse(raw);
  return Number.isFinite(asDate) ? Math.max(0, (asDate - Date.now()) / 1000) : undefined;
}

export async function fetchJson<T>(opts: FetchJsonOptions<T>): Promise<FetchResult<T>> {
  const {
    provider,
    url,
    method = 'GET',
    headers = {},
    body,
    schema,
    cacheKey,
    cacheTtlSeconds = 30,
    allowStale = true,
    timeoutMs = 12_000,
    retries = 2,
    label,
  } = opts;

  if (cacheKey) {
    const hit = await cacheGet<T>(cacheKey);
    if (hit && !hit.stale) {
      return { ok: true, data: hit.value, fromCache: true, stale: false, ageMs: hit.ageMs };
    }
  }

  let lastError = 'unknown error';
  let lastStatus: number | undefined;
  let rateLimited = false;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const startedAt = Date.now();
    try {
      const res = await fetch(url, {
        method,
        headers: {
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        lastStatus = res.status;
        if (res.status === 429) rateLimited = true;
        const text = await res.text().catch(() => '');
        lastError = `HTTP ${res.status} ${text.slice(0, 180)}`.trim();
        if (RETRYABLE.has(res.status) && attempt < retries) {
          await new Promise((r) => setTimeout(r, backoffMs(attempt, parseRetryAfter(res))));
          continue;
        }
        break;
      }

      const json: unknown = await res.json();
      let data: T;
      if (schema) {
        const parsed = schema.safeParse(json);
        if (!parsed.success) {
          // A schema break is a provider contract change, not a transient
          // failure — do not burn retries on it.
          lastError = `schema mismatch: ${parsed.error.issues
            .slice(0, 3)
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`;
          break;
        }
        data = parsed.data;
      } else {
        data = json as T;
      }

      reportSuccess(provider, Date.now() - startedAt);
      if (cacheKey) await cacheSet(cacheKey, data, cacheTtlSeconds);
      return { ok: true, data, fromCache: false, stale: false, ageMs: 0 };
    } catch (e) {
      lastError = errorMessage(e);
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, backoffMs(attempt)));
        continue;
      }
    }
  }

  reportFailure(provider, lastError, { rateLimited });
  log.warn('request failed', { provider, target: label ?? url, error: lastError });

  if (cacheKey && allowStale) {
    const hit = await cacheGet<T>(cacheKey);
    if (hit) {
      return { ok: true, data: hit.value, fromCache: true, stale: true, ageMs: hit.ageMs };
    }
  }
  return { ok: false, error: lastError, status: lastStatus, rateLimited };
}

/** JSON-RPC helper for the EVM and Solana adapters. */
export async function rpcCall<T>(opts: {
  provider: string;
  url: string;
  method: string;
  params: unknown[];
  timeoutMs?: number;
  retries?: number;
  cacheKey?: string;
  cacheTtlSeconds?: number;
}): Promise<FetchResult<T>> {
  const res = await fetchJson<{ result?: T; error?: { message?: string } }>({
    provider: opts.provider,
    url: opts.url,
    method: 'POST',
    body: { jsonrpc: '2.0', id: 1, method: opts.method, params: opts.params },
    timeoutMs: opts.timeoutMs ?? 10_000,
    retries: opts.retries ?? 1,
    cacheKey: opts.cacheKey,
    cacheTtlSeconds: opts.cacheTtlSeconds,
    label: `${opts.provider}:${opts.method}`,
  });
  if (!res.ok) return res;
  if (res.data.error) {
    return { ok: false, error: res.data.error.message ?? 'rpc error', rateLimited: false };
  }
  if (res.data.result === undefined) {
    return { ok: false, error: 'rpc returned no result', rateLimited: false };
  }
  return { ...res, data: res.data.result };
}

/** Run tasks with bounded concurrency so one trend cannot saturate a provider. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      out[index] = await fn(items[index] as T, index);
    }
  });
  await Promise.all(workers);
  return out;
}
