/**
 * In-process state.
 *
 * This is the source of truth for the running process: the dashboard reads from
 * here, so it works with no database at all. Postgres, when configured, is a
 * write-through mirror used for history across restarts (`./persist.ts`).
 *
 * Everything is bounded — `MAX_ACTIVE_TRENDS` records, capped history per
 * record — because the scanner runs forever in one process.
 */

import type {
  EvaluatedTrend,
  FeedEvent,
  SocialMeasurement,
  TrendCandidate,
  TrendTimeline,
} from '../lib/types';
import { env } from '../lib/env';

export interface MarketSample {
  at: number;
  liquidityUsd: number;
  volume1h: number;
  trades1h: number;
  tokenCount: number;
}

export interface TrendRecord {
  candidate: TrendCandidate;
  evaluated?: EvaluatedTrend;
  /** Oldest first, capped. Successive samples drive every velocity metric. */
  measurements: SocialMeasurement[];
  marketHistory: MarketSample[];
  timeline: TrendTimeline;
  lastVerifiedAt?: number;
  lastMarketScanAt?: number;
}

const MEASUREMENT_HISTORY = 24;
const MARKET_HISTORY = 48;
const EVENT_HISTORY = 400;

const trends = new Map<string, TrendRecord>();
const events: FeedEvent[] = [];
let eventSeq = 0;

export function upsertCandidate(candidate: TrendCandidate): TrendRecord {
  const existing = trends.get(candidate.slug);
  if (existing) {
    // Later sightings enrich the record; the original detection time is kept.
    existing.candidate = {
      ...existing.candidate,
      ...candidate,
      discoveredAt: existing.candidate.discoveredAt,
      aliases: [...new Set([...existing.candidate.aliases, ...candidate.aliases])].slice(0, 12),
      citations: [...new Set([...candidate.citations, ...existing.candidate.citations])].slice(0, 12),
    };
    return existing;
  }
  const record: TrendRecord = {
    candidate,
    measurements: [],
    marketHistory: [],
    timeline: { trendDetectedAt: candidate.discoveredAt },
  };
  trends.set(candidate.slug, record);
  return record;
}

export function recordMeasurement(slug: string, measurement: SocialMeasurement): void {
  const record = trends.get(slug);
  if (!record) return;
  record.measurements.push(measurement);
  if (record.measurements.length > MEASUREMENT_HISTORY) record.measurements.shift();
  record.lastVerifiedAt = measurement.measuredAt;
  if (measurement.posts > 0 && record.timeline.firstSocialSignalAt === undefined) {
    record.timeline.firstSocialSignalAt = measurement.firstPostAt ?? measurement.measuredAt;
  }
  if (
    (measurement.cryptoPosts > 0 || measurement.cryptoAuthors > 0) &&
    record.timeline.firstCryptoSignalAt === undefined
  ) {
    record.timeline.firstCryptoSignalAt = measurement.measuredAt;
    const from = record.timeline.firstSocialSignalAt;
    if (from !== undefined) {
      record.timeline.socialToCryptoLagMs = Math.max(0, measurement.measuredAt - from);
    }
  }
}

export function recordMarketSample(slug: string, sample: MarketSample): void {
  const record = trends.get(slug);
  if (!record) return;
  record.marketHistory.push(sample);
  if (record.marketHistory.length > MARKET_HISTORY) record.marketHistory.shift();
  record.lastMarketScanAt = sample.at;
}

export function recordEvaluation(slug: string, evaluated: EvaluatedTrend): void {
  const record = trends.get(slug);
  if (!record) return;
  record.evaluated = evaluated;
  record.timeline = evaluated.timeline;
}

/** Timeline fields the market phase discovers. */
export function markTokenized(
  slug: string,
  info: { at: number; chain?: EvaluatedTrend['timeline']['firstTokenizedChain']; liquidityUsd: number },
): void {
  const record = trends.get(slug);
  if (!record) return;
  if (record.timeline.firstTokenDetectedAt === undefined) {
    record.timeline.firstTokenDetectedAt = info.at;
    record.timeline.firstTokenizedChain = info.chain;
  }
  if (info.liquidityUsd > 0 && record.timeline.firstLiquidityAt === undefined) {
    record.timeline.firstLiquidityAt = info.at;
  }
}

export function markVolumeSpike(slug: string, at: number): void {
  const record = trends.get(slug);
  if (!record) return;
  if (record.timeline.firstVolumeSpikeAt === undefined) record.timeline.firstVolumeSpikeAt = at;
}

export function getTrend(slug: string): TrendRecord | undefined {
  return trends.get(slug);
}

export function listTrends(): TrendRecord[] {
  return [...trends.values()];
}

export function trendCount(): number {
  return trends.size;
}

/** The two most recent measurements, for velocity. */
export function measurementPair(
  record: TrendRecord,
): { current?: SocialMeasurement; previous?: SocialMeasurement } {
  const n = record.measurements.length;
  return { current: record.measurements[n - 1], previous: record.measurements[n - 2] };
}

/** Percent change between the newest market sample and the one before it. */
export function marketGrowth(record: TrendRecord): {
  volumePct?: number;
  liquidityPct?: number;
  traderPct?: number;
} {
  const n = record.marketHistory.length;
  const current = record.marketHistory[n - 1];
  const previous = record.marketHistory[n - 2];
  if (!current || !previous) return {};
  const pct = (from: number, to: number): number | undefined =>
    from === 0 ? (to === 0 ? 0 : undefined) : ((to - from) / Math.abs(from)) * 100;
  return {
    volumePct: pct(previous.volume1h, current.volume1h),
    liquidityPct: pct(previous.liquidityUsd, current.liquidityUsd),
    traderPct: pct(previous.trades1h, current.trades1h),
  };
}

/**
 * Drop the least interesting records once the cap is exceeded: keep anything
 * tokenized or recently accelerating, evict stale low scores first.
 */
export function pruneTrends(): number {
  const max = env().MAX_ACTIVE_TRENDS;
  if (trends.size <= max) return 0;
  const ranked = [...trends.values()].sort((a, b) => {
    const score = (r: TrendRecord) =>
      (r.evaluated?.tokens.length ?? 0) * 1000 +
      (r.evaluated?.earlyScore.total ?? 0) +
      (r.lastVerifiedAt ? 0 : -50);
    return score(b) - score(a);
  });
  let removed = 0;
  for (const record of ranked.slice(max)) {
    trends.delete(record.candidate.slug);
    removed += 1;
  }
  return removed;
}

export function pushEvent(event: Omit<FeedEvent, 'id'>): FeedEvent {
  eventSeq += 1;
  const full: FeedEvent = { ...event, id: `${event.at}-${eventSeq}` };
  events.unshift(full);
  if (events.length > EVENT_HISTORY) events.length = EVENT_HISTORY;
  return full;
}

export function listEvents(limit = 60): FeedEvent[] {
  return events.slice(0, limit);
}

/** Test hook. */
export function resetStore(): void {
  trends.clear();
  events.length = 0;
  eventSeq = 0;
}
