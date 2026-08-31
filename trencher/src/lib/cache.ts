/**
 * Response cache. Backed by an in-process Map, optionally fronted by Upstash
 * Redis REST so a fleet of Workers isolates shares provider budget.
 *
 * The in-process layer is intentionally the source of truth for TTL: Workers
 * isolates are short-lived, so a local hit is free and a miss falls through to
 * Redis before the network.
 */

import { env } from './env';
import { errorMessage, logger } from './logger';

const log = logger('cache');

interface Entry {
  value: unknown;
  expiresAt: number;
  /** Kept after expiry so callers can serve stale data when a provider dies. */
  storedAt: number;
}

const MAX_ENTRIES = 2000;
const local = new Map<string, Entry>();

function evictIfNeeded(): void {
  if (local.size <= MAX_ENTRIES) return;
  const overflow = local.size - MAX_ENTRIES;
  let i = 0;
  for (const key of local.keys()) {
    local.delete(key);
    i += 1;
    if (i >= overflow) break;
  }
}

function redis(): { url: string; token: string } | undefined {
  const e = env();
  if (!e.UPSTASH_REDIS_REST_URL || !e.UPSTASH_REDIS_REST_TOKEN) return undefined;
  return { url: e.UPSTASH_REDIS_REST_URL.replace(/\/+$/, ''), token: e.UPSTASH_REDIS_REST_TOKEN };
}

async function redisGet(key: string): Promise<string | undefined> {
  const r = redis();
  if (!r) return undefined;
  try {
    const res = await fetch(`${r.url}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${r.token}` },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { result?: string | null };
    return body.result ?? undefined;
  } catch (e) {
    log.debug('redis get failed', { error: errorMessage(e) });
    return undefined;
  }
}

async function redisSet(key: string, value: string, ttlSeconds: number): Promise<void> {
  const r = redis();
  if (!r) return;
  try {
    await fetch(`${r.url}/set/${encodeURIComponent(key)}?EX=${Math.max(1, ttlSeconds)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${r.token}`, 'content-type': 'text/plain' },
      body: value,
      signal: AbortSignal.timeout(2500),
    });
  } catch (e) {
    log.debug('redis set failed', { error: errorMessage(e) });
  }
}

export interface CacheHit<T> {
  value: T;
  /** True when the TTL has passed — caller decides whether stale is acceptable. */
  stale: boolean;
  ageMs: number;
}

export async function cacheGet<T>(key: string): Promise<CacheHit<T> | undefined> {
  const now = Date.now();
  const hit = local.get(key);
  if (hit) {
    return { value: hit.value as T, stale: hit.expiresAt <= now, ageMs: now - hit.storedAt };
  }
  const raw = await redisGet(key);
  if (raw === undefined) return undefined;
  try {
    const parsed = JSON.parse(raw) as Entry;
    local.set(key, parsed);
    return {
      value: parsed.value as T,
      stale: parsed.expiresAt <= now,
      ageMs: now - parsed.storedAt,
    };
  } catch {
    return undefined;
  }
}

export async function cacheSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const now = Date.now();
  const entry: Entry = { value, storedAt: now, expiresAt: now + ttlSeconds * 1000 };
  local.set(key, entry);
  evictIfNeeded();
  // Keep stale copies around twice as long as the TTL so fallback has something.
  await redisSet(key, JSON.stringify(entry), ttlSeconds * 2);
}

/** Test hook. */
export function clearCache(): void {
  local.clear();
}

export function cacheStats(): { entries: number; redis: boolean } {
  return { entries: local.size, redis: redis() !== undefined };
}
