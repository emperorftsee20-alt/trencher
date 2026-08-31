/**
 * The background pipeline.
 *
 * Three phases on independent intervals, because they cost wildly different
 * amounts: discovery is one expensive LLM call, verification is a paid API per
 * trend, market scanning is many free-but-rate-limited aggregator calls.
 *
 *   discovery  (DISCOVERY_INTERVAL_SECONDS, default 600s) — propose trends
 *   verify     (VERIFY_INTERVAL_SECONDS,    default 120s) — measure them on X
 *   market     (MARKET_INTERVAL_SECONDS,    default  30s) — find/refresh tokens
 *
 * Each phase is single-flight: a tick that arrives while the previous one is
 * still running is skipped, not queued, so a slow provider cannot pile up work.
 *
 * Every phase re-evaluates the trends it touched and emits the resulting
 * transition events. A phase that produces nothing is not an error — with no
 * XAI_API_KEY discovery legitimately produces zero candidates forever.
 */

import { env } from '../lib/env';
import { errorMessage, logger } from '../lib/logger';
import { mapLimit } from '../lib/http';
import type { EvaluatedTrend, FeedEvent, TokenMatch } from '../lib/types';
import { discoverTrends } from '../social/xai';
import { verifyTrend } from '../social/verify';
import { findTrendTokens } from '../dex/resolve';
import { evaluateRecord } from '../scoring/evaluate';
import { transitionEvents } from '../alerts/engine';
import {
  getTrend,
  listTrends,
  pruneTrends,
  pushEvent,
  recordEvaluation,
  recordMarketSample,
  recordMeasurement,
  markTokenized,
  markVolumeSpike,
  upsertCandidate,
  type TrendRecord,
} from '../store/memory';
import {
  finishScanRun,
  hydrate,
  persistEvent,
  persistMeasurement,
  persistProviderHealth,
  persistTokens,
  persistTrend,
  startScanRun,
} from '../store/persist';
import { registerAllProviders } from './providers';

const log = logger('scanner');

export type Phase = 'discovery' | 'verify' | 'market';

export interface PhaseState {
  running: boolean;
  lastStartedAt?: number;
  lastFinishedAt?: number;
  lastDurationMs?: number;
  lastError?: string;
  runs: number;
  /** Phase-specific counters from the last completed run. */
  lastStats?: Record<string, number>;
}

const state: Record<Phase, PhaseState> = {
  discovery: { running: false, runs: 0 },
  verify: { running: false, runs: 0 },
  market: { running: false, runs: 0 },
};

/** Trends whose market data is refreshed per market tick. */
const MARKET_BATCH = 10;
/** Trends verified per verify tick. */
const VERIFY_BATCH = 6;
/** A 1h volume jump this large counts as the first volume spike. */
const VOLUME_SPIKE_PCT = 150;

function emit(events: ReturnType<typeof transitionEvents>): void {
  for (const draft of events) {
    const full: FeedEvent = pushEvent(draft);
    void persistEvent(full);
  }
}

/** Re-score one record and publish whatever the change implies. */
async function reevaluate(record: TrendRecord, tokens: TokenMatch[]): Promise<EvaluatedTrend> {
  const before = record.evaluated;
  const after = evaluateRecord(record, tokens);
  recordEvaluation(record.candidate.slug, after);
  emit(transitionEvents(before, after));
  await persistTrend(record.candidate, after);
  return after;
}

async function runPhase(
  phase: Phase,
  body: () => Promise<Record<string, number>>,
): Promise<Record<string, number> | undefined> {
  const s = state[phase];
  if (s.running) {
    log.debug('tick skipped, still running', { phase });
    return undefined;
  }
  s.running = true;
  s.lastStartedAt = Date.now();
  s.lastError = undefined;
  const runId = await startScanRun(phase);
  try {
    const stats = await body();
    s.lastStats = stats;
    await finishScanRun(runId, true, stats);
    log.info('phase complete', { phase, ...stats });
    return stats;
  } catch (e) {
    s.lastError = errorMessage(e);
    await finishScanRun(runId, false, undefined, s.lastError);
    log.error('phase failed', { phase, error: s.lastError });
    return undefined;
  } finally {
    s.running = false;
    s.runs += 1;
    s.lastFinishedAt = Date.now();
    s.lastDurationMs = s.lastFinishedAt - (s.lastStartedAt ?? s.lastFinishedAt);
  }
}

export async function discoveryPhase(): Promise<Record<string, number> | undefined> {
  return runPhase('discovery', async () => {
    const candidates = await discoverTrends({ limit: 12 });
    let created = 0;
    for (const candidate of candidates) {
      const existed = getTrend(candidate.slug) !== undefined;
      upsertCandidate(candidate);
      if (!existed) created += 1;
      await persistTrend(candidate, getTrend(candidate.slug)?.evaluated);
    }
    const pruned = pruneTrends();
    await persistProviderHealth();
    return { proposed: candidates.length, created, pruned };
  });
}

/** Verify the trends whose measurement is oldest — a fair rotation. */
export async function verifyPhase(): Promise<Record<string, number> | undefined> {
  return runPhase('verify', async () => {
    const due = listTrends()
      .sort((a, b) => (a.lastVerifiedAt ?? 0) - (b.lastVerifiedAt ?? 0))
      .slice(0, VERIFY_BATCH);
    if (due.length === 0) return { verified: 0, measured: 0, estimated: 0 };

    let measured = 0;
    let estimated = 0;
    await mapLimit(due, 3, async (record) => {
      const result = await verifyTrend(record.candidate);
      if (!result.measurement) return;
      recordMeasurement(record.candidate.slug, result.measurement);
      await persistMeasurement(record.candidate.slug, result.measurement);
      measured += 1;
      if (result.origin === 'llm') estimated += 1;
      await reevaluate(record, record.evaluated?.tokens ?? []);
    });
    await persistProviderHealth();
    return { verified: due.length, measured, estimated };
  });
}

export async function marketPhase(): Promise<Record<string, number> | undefined> {
  return runPhase('market', async () => {
    // Prefer trends that already have social signal, then oldest scan first.
    const due = listTrends()
      .sort((a, b) => {
        const signal = (r: TrendRecord) => (r.measurements.length > 0 ? 1 : 0);
        return signal(b) - signal(a) || (a.lastMarketScanAt ?? 0) - (b.lastMarketScanAt ?? 0);
      })
      .slice(0, MARKET_BATCH);
    if (due.length === 0) return { scanned: 0, withTokens: 0, tokens: 0 };

    let withTokens = 0;
    let tokens = 0;
    await mapLimit(due, 2, async (record) => {
      const matches = await findTrendTokens(record.candidate);
      const at = Date.now();
      const liquidityUsd = matches.reduce((a, m) => a + m.totalLiquidityUsd, 0);
      const volume1h = matches.reduce((a, m) => a + m.totalVolume1h, 0);
      const trades1h = matches.reduce((a, m) => a + m.buys1h + m.sells1h, 0);

      const previous = record.marketHistory[record.marketHistory.length - 1];
      recordMarketSample(record.candidate.slug, {
        at,
        liquidityUsd,
        volume1h,
        trades1h,
        tokenCount: matches.length,
      });

      if (matches.length > 0) {
        withTokens += 1;
        tokens += matches.length;
        markTokenized(record.candidate.slug, {
          at,
          chain: matches[0]?.token.chain,
          liquidityUsd,
        });
      }
      if (
        previous &&
        previous.volume1h > 0 &&
        ((volume1h - previous.volume1h) / previous.volume1h) * 100 >= VOLUME_SPIKE_PCT
      ) {
        markVolumeSpike(record.candidate.slug, at);
      }

      const evaluated = await reevaluate(record, matches);
      if (matches.length > 0) await persistTokens(record.candidate.slug, evaluated);
    });
    await persistProviderHealth();
    return { scanned: due.length, withTokens, tokens };
  });
}

/** One full cycle, in dependency order. Used by `npm run scan:once`. */
export async function scanOnce(): Promise<Record<Phase, Record<string, number> | undefined>> {
  registerAllProviders();
  return {
    discovery: await discoveryPhase(),
    verify: await verifyPhase(),
    market: await marketPhase(),
  };
}

const timers: ReturnType<typeof setInterval>[] = [];
let started = false;

export interface ScannerStatus {
  enabled: boolean;
  started: boolean;
  intervals: { discovery: number; verify: number; market: number };
  phases: Record<Phase, PhaseState>;
  trends: number;
}

export function scannerStatus(): ScannerStatus {
  const e = env();
  return {
    enabled: e.SCANNER_ENABLED,
    started,
    intervals: {
      discovery: e.DISCOVERY_INTERVAL_SECONDS,
      verify: e.VERIFY_INTERVAL_SECONDS,
      market: e.MARKET_INTERVAL_SECONDS,
    },
    phases: state,
    trends: listTrends().length,
  };
}

/**
 * Start the background loops exactly once per process. Safe to call from every
 * request handler; the guard makes repeat calls free.
 */
export function ensureScanner(): void {
  if (started) return;
  started = true;
  registerAllProviders();

  const e = env();
  if (!e.SCANNER_ENABLED) {
    log.info('scanner disabled by SCANNER_ENABLED=0 — serving API only');
    return;
  }

  void (async () => {
    await hydrate();
    // Kick each phase immediately so a cold start has data within seconds
    // rather than after a full interval.
    void discoveryPhase().then(() => verifyPhase()).then(() => marketPhase());
  })();

  timers.push(setInterval(() => void discoveryPhase(), e.DISCOVERY_INTERVAL_SECONDS * 1000));
  timers.push(setInterval(() => void verifyPhase(), e.VERIFY_INTERVAL_SECONDS * 1000));
  timers.push(setInterval(() => void marketPhase(), e.MARKET_INTERVAL_SECONDS * 1000));
  for (const timer of timers) timer.unref?.();
  log.info('scanner started', scannerStatus().intervals);
}

/** Test/shutdown hook. */
export function stopScanner(): void {
  for (const timer of timers) clearInterval(timer);
  timers.length = 0;
  started = false;
}
