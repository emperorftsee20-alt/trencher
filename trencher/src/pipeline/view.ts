/**
 * Read-model for the dashboard and the API. Both surfaces must show the same
 * numbers, so neither computes anything on its own: they call in here, and this
 * module is the only place that turns store records into view payloads.
 *
 * Everything is synchronous and in-memory — rendering a page never triggers a
 * provider call. Data only changes when a scanner phase writes to the store.
 */

import { allProviders, providerSummary, type ProviderRecord } from '../lib/health';
import type {
  ArbitrageSignal,
  EvaluatedTrend,
  FeedEvent,
  RiskReport,
  SocialMeasurement,
  TrendStage,
} from '../lib/types';
import { isEstimated } from '../social/verify';
import { rankTrends } from '../scoring/evaluate';
import { scanArbitrage, viableSignals } from '../scoring/arbitrage';
import { assessToken } from '../risk/report';
import { ACTIONABLE_STAGES, STAGE_ORDER } from '../scoring/stage';
import { scannerStatus, type ScannerStatus } from './scanner';
import { getTrend, listEvents, listTrends, marketGrowth, type MarketSample } from '../store/memory';

export interface TrendListItem {
  trend: EvaluatedTrend;
  /** True when the social numbers came from a model, not from the X API. */
  estimated: boolean;
  liquidityUsd: number;
  volume1h: number;
}

export interface Totals {
  trends: number;
  evaluated: number;
  actionable: number;
  tokenized: number;
  liquidityUsd: number;
  estimatedTrends: number;
}

export interface DashboardData {
  items: TrendListItem[];
  stageCounts: Record<TrendStage, number>;
  totals: Totals;
  events: FeedEvent[];
  providers: ProviderRecord[];
  providerSummary: ReturnType<typeof providerSummary>;
  scanner: ScannerStatus;
  arbitrage: ArbitrageSignal[];
  /** Populated when nothing was found and a provider explains why. */
  blockers: string[];
  generatedAt: number;
}

function item(trend: EvaluatedTrend): TrendListItem {
  return {
    trend,
    estimated: isEstimated(trend.measurement),
    liquidityUsd: trend.tokens.reduce((a, t) => a + t.totalLiquidityUsd, 0),
    volume1h: trend.tokens.reduce((a, t) => a + t.totalVolume1h, 0),
  };
}

function emptyStageCounts(): Record<TrendStage, number> {
  return Object.fromEntries(STAGE_ORDER.map((s) => [s, 0])) as Record<TrendStage, number>;
}

/**
 * Why the board is empty, in the provider's own words. Without this an empty
 * dashboard reads as "nothing is trending" when the truth is usually "no
 * research key is configured".
 */
export function blockers(): string[] {
  const out: string[] = [];
  for (const p of allProviders()) {
    if (p.kind !== 'social-research' && p.kind !== 'social-data') continue;
    if (p.status === 'NOT_CONFIGURED') out.push(`${p.label}: ${p.note ?? 'not configured'}`);
    else if (p.status === 'OFFLINE') out.push(`${p.label}: offline — ${p.lastError ?? 'unknown error'}`);
  }
  return out;
}

export function evaluatedTrends(): EvaluatedTrend[] {
  return rankTrends(
    listTrends()
      .map((r) => r.evaluated)
      .filter((t): t is EvaluatedTrend => t !== undefined),
  );
}

export function dashboardData(): DashboardData {
  const ranked = evaluatedTrends();
  const items = ranked.map(item);
  const stageCounts = emptyStageCounts();
  for (const trend of ranked) stageCounts[trend.stage] += 1;

  const matches = ranked.flatMap((t) => t.tokens);
  return {
    items,
    stageCounts,
    totals: {
      trends: listTrends().length,
      evaluated: ranked.length,
      actionable: ranked.filter((t) => ACTIONABLE_STAGES.includes(t.stage)).length,
      tokenized: ranked.filter((t) => t.tokens.length > 0).length,
      liquidityUsd: items.reduce((a, i) => a + i.liquidityUsd, 0),
      estimatedTrends: items.filter((i) => i.estimated).length,
    },
    events: listEvents(40),
    providers: allProviders(),
    providerSummary: providerSummary(),
    scanner: scannerStatus(),
    arbitrage: viableSignals(scanArbitrage(matches)),
    blockers: ranked.length === 0 ? blockers() : [],
    generatedAt: Date.now(),
  };
}

export interface TrendFilter {
  stage?: TrendStage;
  /** Only stages the operator can still act on. */
  actionable?: boolean;
  /** Only trends that already have at least one matched token. */
  tokenized?: boolean;
  minScore?: number;
  query?: string;
  limit?: number;
}

/**
 * Free-text match over everything a human would type: the phrase, its aliases,
 * the communities carrying it, and the symbol/name/address of any matched token.
 */
export function matchesQuery(trend: EvaluatedTrend, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  const haystack = [
    trend.slug,
    trend.phrase,
    trend.description,
    ...trend.aliases,
    ...trend.communities,
    ...trend.tokens.flatMap((t) => [t.token.symbol, t.token.name, t.token.address, t.token.chain]),
  ];
  return haystack.some((value) => value.toLowerCase().includes(q));
}

export function filterTrends(filter: TrendFilter = {}): TrendListItem[] {
  let ranked = evaluatedTrends();
  if (filter.stage) ranked = ranked.filter((t) => t.stage === filter.stage);
  if (filter.actionable) ranked = ranked.filter((t) => ACTIONABLE_STAGES.includes(t.stage));
  if (filter.tokenized) ranked = ranked.filter((t) => t.tokens.length > 0);
  if (filter.minScore !== undefined) {
    const min = filter.minScore;
    ranked = ranked.filter((t) => t.earlyScore.total >= min);
  }
  if (filter.query) ranked = ranked.filter((t) => matchesQuery(t, filter.query as string));
  const items = ranked.map(item);
  return filter.limit === undefined ? items : items.slice(0, filter.limit);
}

export function feedEvents(limit = 60): FeedEvent[] {
  return listEvents(limit);
}

export interface ProviderHealthView {
  summary: ReturnType<typeof providerSummary>;
  providers: ProviderRecord[];
  blockers: string[];
}

export function providerHealth(): ProviderHealthView {
  return { summary: providerSummary(), providers: allProviders(), blockers: blockers() };
}

export function arbitrageView(opts: { viableOnly?: boolean } = {}): ArbitrageSignal[] {
  const signals = scanArbitrage(evaluatedTrends().flatMap((t) => t.tokens));
  return opts.viableOnly === false ? signals : viableSignals(signals);
}

export interface TrendDetail {
  trend: EvaluatedTrend;
  estimated: boolean;
  measurements: SocialMeasurement[];
  marketHistory: MarketSample[];
  growth: ReturnType<typeof marketGrowth>;
  risks: RiskReport[];
  arbitrage: ArbitrageSignal[];
  candidateCitations: string[];
  lastVerifiedAt?: number;
  lastMarketScanAt?: number;
}

export function trendDetail(slug: string): TrendDetail | undefined {
  const record = getTrend(slug);
  if (!record?.evaluated) return undefined;
  const trend = record.evaluated;
  return {
    trend,
    estimated: isEstimated(trend.measurement),
    measurements: record.measurements,
    marketHistory: record.marketHistory,
    growth: marketGrowth(record),
    risks: trend.tokens.map((t) => assessToken(t)),
    arbitrage: scanArbitrage(trend.tokens),
    candidateCitations: record.candidate.citations,
    lastVerifiedAt: record.lastVerifiedAt,
    lastMarketScanAt: record.lastMarketScanAt,
  };
}
