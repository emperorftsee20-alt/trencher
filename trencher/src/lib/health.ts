/**
 * Provider health registry.
 *
 * Every outbound integration registers itself here once, then reports the
 * outcome of each call. The dashboard reads this so a provider outage is
 * visible instead of silently degrading the scores.
 *
 * Status meaning:
 *  - NOT_CONFIGURED: required credential/base URL absent. Never called.
 *  - HEALTHY:        recent calls succeeded.
 *  - DEGRADED:       some recent calls failed, or responses are slow/rate limited.
 *  - OFFLINE:        the last several consecutive calls failed.
 *  - UNKNOWN:        configured but not yet called in this process.
 */

export type ProviderStatus =
  | 'HEALTHY'
  | 'DEGRADED'
  | 'OFFLINE'
  | 'NOT_CONFIGURED'
  | 'UNKNOWN';

export type ProviderKind =
  | 'social-research'
  | 'social-data'
  | 'token-discovery'
  | 'market-data'
  | 'launchpad'
  | 'risk'
  | 'rpc';

export interface ProviderRecord {
  id: string;
  label: string;
  kind: ProviderKind;
  /** Human-readable note, e.g. which env var to set. */
  note?: string;
  /** Docs URL so the UI can link out. */
  docs?: string;
  configured: boolean;
  status: ProviderStatus;
  lastOkAt?: number;
  lastFailAt?: number;
  lastError?: string;
  /** Rolling window of the last 20 outcomes, newest last. */
  window: boolean[];
  calls: number;
  failures: number;
  rateLimited: number;
  /** Exponential moving average of latency in ms. */
  latencyMs?: number;
}

const WINDOW = 20;
const OFFLINE_STREAK = 4;

const registry = new Map<string, ProviderRecord>();

export interface RegisterOptions {
  id: string;
  label: string;
  kind: ProviderKind;
  configured: boolean;
  note?: string;
  docs?: string;
}

export function registerProvider(opts: RegisterOptions): ProviderRecord {
  const existing = registry.get(opts.id);
  if (existing) {
    // Configuration can flip at runtime in dev when env changes; keep stats.
    existing.configured = opts.configured;
    existing.note = opts.note ?? existing.note;
    if (!opts.configured) existing.status = 'NOT_CONFIGURED';
    else if (existing.status === 'NOT_CONFIGURED') existing.status = 'UNKNOWN';
    return existing;
  }
  const rec: ProviderRecord = {
    ...opts,
    status: opts.configured ? 'UNKNOWN' : 'NOT_CONFIGURED',
    window: [],
    calls: 0,
    failures: 0,
    rateLimited: 0,
  };
  registry.set(opts.id, rec);
  return rec;
}

function recompute(rec: ProviderRecord): void {
  if (!rec.configured) {
    rec.status = 'NOT_CONFIGURED';
    return;
  }
  if (rec.window.length === 0) {
    rec.status = 'UNKNOWN';
    return;
  }
  const tail = rec.window.slice(-OFFLINE_STREAK);
  if (tail.length === OFFLINE_STREAK && tail.every((ok) => !ok)) {
    rec.status = 'OFFLINE';
    return;
  }
  const recent = rec.window.slice(-10);
  const bad = recent.filter((ok) => !ok).length;
  rec.status = bad === 0 ? 'HEALTHY' : bad >= Math.ceil(recent.length / 2) ? 'OFFLINE' : 'DEGRADED';
}

function push(rec: ProviderRecord, ok: boolean): void {
  rec.window.push(ok);
  if (rec.window.length > WINDOW) rec.window.shift();
  rec.calls += 1;
  if (!ok) rec.failures += 1;
  recompute(rec);
}

export function reportSuccess(id: string, latencyMs?: number): void {
  const rec = registry.get(id);
  if (!rec) return;
  rec.lastOkAt = Date.now();
  if (latencyMs !== undefined) {
    rec.latencyMs = rec.latencyMs === undefined ? latencyMs : rec.latencyMs * 0.7 + latencyMs * 0.3;
  }
  push(rec, true);
}

export function reportFailure(id: string, error: string, opts?: { rateLimited?: boolean }): void {
  const rec = registry.get(id);
  if (!rec) return;
  rec.lastFailAt = Date.now();
  rec.lastError = error.slice(0, 300);
  if (opts?.rateLimited) rec.rateLimited += 1;
  push(rec, false);
}

export function getProvider(id: string): ProviderRecord | undefined {
  return registry.get(id);
}

export function isConfigured(id: string): boolean {
  return registry.get(id)?.configured ?? false;
}

export function allProviders(): ProviderRecord[] {
  return [...registry.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
  );
}

export interface ProviderSummary {
  total: number;
  healthy: number;
  degraded: number;
  offline: number;
  notConfigured: number;
  unknown: number;
}

export function providerSummary(): ProviderSummary {
  const list = allProviders();
  return {
    total: list.length,
    healthy: list.filter((p) => p.status === 'HEALTHY').length,
    degraded: list.filter((p) => p.status === 'DEGRADED').length,
    offline: list.filter((p) => p.status === 'OFFLINE').length,
    notConfigured: list.filter((p) => p.status === 'NOT_CONFIGURED').length,
    unknown: list.filter((p) => p.status === 'UNKNOWN').length,
  };
}

/** Test hook. */
export function resetProviders(): void {
  registry.clear();
}
