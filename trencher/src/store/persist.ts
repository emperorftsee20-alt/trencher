/**
 * Postgres write-through.
 *
 * Never on the request path and never awaited by the scoring code: persistence
 * failures are logged and swallowed, because losing history is much cheaper than
 * stalling the scanner. When DATABASE_URL is absent every function here is a
 * no-op and the app runs entirely from `./memory.ts`.
 */

import { desc, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db';
import { errorMessage, logger } from '../lib/logger';
import { allProviders } from '../lib/health';
import type {
  EvaluatedTrend,
  FeedEvent,
  SocialMeasurement,
  TrendCandidate,
} from '../lib/types';
import { env } from '../lib/env';
import type { MarketSample } from './memory';
import { recordMarketSample, recordMeasurement, upsertCandidate, getTrend } from './memory';

const log = logger('persist');

function toDate(ms: number | undefined): Date | null {
  return ms === undefined || !Number.isFinite(ms) ? null : new Date(ms);
}

async function safely(what: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (e) {
    log.warn('write failed', { what, error: errorMessage(e) });
  }
}

export async function persistTrend(
  candidate: TrendCandidate,
  evaluated: EvaluatedTrend | undefined,
): Promise<void> {
  const d = await db();
  if (!d) return;
  const row = {
    slug: candidate.slug,
    phrase: candidate.phrase,
    description: candidate.description,
    origin: candidate.origin ?? null,
    aliases: candidate.aliases,
    communities: candidate.communities,
    researcher: candidate.researcher,
    citations: candidate.citations,
    stage: evaluated?.stage ?? 'DISCOVERY',
    earlyScore: evaluated?.earlyScore.total ?? null,
    earlyScoreBreakdown: evaluated?.earlyScore ?? null,
    socialVelocityPct: evaluated?.socialVelocityPct ?? null,
    communitySpread: evaluated?.communitySpread.score ?? null,
    organicPct: evaluated?.organicity.organicPct ?? null,
    contaminationPct: evaluated?.organicity.contaminationPct ?? null,
    cryptoAwareness: evaluated?.cryptoAwareness.score ?? null,
    tokenCount: evaluated?.tokens.length ?? 0,
    trendDetectedAt: new Date(candidate.discoveredAt),
    firstSocialSignalAt: toDate(evaluated?.timeline.firstSocialSignalAt),
    firstCryptoSignalAt: toDate(evaluated?.timeline.firstCryptoSignalAt),
    firstTokenDetectedAt: toDate(evaluated?.timeline.firstTokenDetectedAt),
    firstLiquidityAt: toDate(evaluated?.timeline.firstLiquidityAt),
    firstVolumeSpikeAt: toDate(evaluated?.timeline.firstVolumeSpikeAt),
    firstTokenizedChain: evaluated?.timeline.firstTokenizedChain ?? null,
    updatedAt: new Date(),
  };

  await safely('social_trends', () =>
    d
      .insert(schema.socialTrends)
      .values(row)
      .onConflictDoUpdate({
        target: schema.socialTrends.slug,
        set: { ...row, trendDetectedAt: sql`least(${schema.socialTrends.trendDetectedAt}, ${row.trendDetectedAt})` },
      }),
  );

  if (evaluated) {
    await safely('trend_scores', () =>
      d.insert(schema.trendScores).values({
        slug: candidate.slug,
        earlyScore: evaluated.earlyScore.total,
        trendScore: evaluated.earlyScore.total,
        stage: evaluated.stage,
        breakdown: evaluated.earlyScore,
      }),
    );
  }
}

export async function persistMeasurement(slug: string, m: SocialMeasurement): Promise<void> {
  const d = await db();
  if (!d) return;
  await safely('social_snapshots', () =>
    d.insert(schema.socialSnapshots).values({
      slug,
      window: m.window,
      posts: m.posts,
      uniqueAuthors: m.uniqueAuthors,
      engagement: m.engagement,
      organicPosts: m.organicPosts,
      cryptoPosts: m.cryptoPosts,
      cryptoAuthors: m.cryptoAuthors,
      communityCounts: m.communityCounts as Record<string, number>,
      source: m.source,
      capturedAt: new Date(m.measuredAt),
    }),
  );
}

export async function persistTokens(slug: string, evaluated: EvaluatedTrend): Promise<void> {
  const d = await db();
  if (!d) return;
  for (const match of evaluated.tokens) {
    const token = match.token;
    await safely('tokens', () =>
      d
        .insert(schema.tokens)
        .values({
          chainId: token.chain,
          address: token.address,
          symbol: token.symbol,
          name: token.name,
          decimals: token.decimals ?? null,
          imageUrl: token.imageUrl ?? null,
          links: [
            ...(token.websites ?? []).map((url) => ({ type: 'website', url })),
            ...(token.socials ?? []),
          ],
          createdAt: toDate(token.createdAt),
        })
        .onConflictDoUpdate({
          target: [schema.tokens.chainId, schema.tokens.address],
          set: { symbol: token.symbol, name: token.name, imageUrl: token.imageUrl ?? null },
        }),
    );

    const candidateRow = {
      slug,
      chainId: token.chain,
      address: token.address,
      symbol: token.symbol,
      name: token.name,
      confidence: match.confidence,
      reasons: match.reasons,
      liquidityUsd: match.totalLiquidityUsd,
      volume1h: match.totalVolume1h,
      volume24h: match.totalVolume24h,
      dexCount: match.dexCount,
      pairCreatedAt: toDate(match.ageMs === undefined ? undefined : Date.now() - match.ageMs),
      updatedAt: new Date(),
    };
    await safely('token_candidates', () =>
      d
        .insert(schema.tokenCandidates)
        .values(candidateRow)
        .onConflictDoUpdate({
          target: [
            schema.tokenCandidates.slug,
            schema.tokenCandidates.chainId,
            schema.tokenCandidates.address,
          ],
          set: candidateRow,
        }),
    );

    for (const market of match.markets) {
      await safely('pools', () =>
        d
          .insert(schema.pools)
          .values({
            chainId: market.chain,
            dexId: market.dex,
            pairAddress: market.pairAddress,
            baseAddress: market.baseToken.address,
            quoteSymbol: market.quoteSymbol,
            createdAt: toDate(market.pairCreatedAt),
          })
          .onConflictDoNothing({
            target: [schema.pools.chainId, schema.pools.pairAddress],
          }),
      );
      await safely('market_snapshots', () =>
        d.insert(schema.marketSnapshots).values({
          chainId: market.chain,
          address: market.baseToken.address,
          dexId: market.dex,
          pairAddress: market.pairAddress,
          priceUsd: market.priceUsd ?? null,
          liquidityUsd: market.liquidityUsd ?? null,
          volume5m: market.volume5m ?? null,
          volume1h: market.volume1h ?? null,
          volume24h: market.volume24h ?? null,
          buys5m: market.buys5m ?? null,
          sells5m: market.sells5m ?? null,
          buys1h: market.buys1h ?? null,
          sells1h: market.sells1h ?? null,
          marketCapUsd: market.marketCapUsd ?? null,
          source: market.source,
          capturedAt: new Date(market.timestamp),
        }),
      );
    }
  }
}

export async function persistEvent(event: FeedEvent): Promise<void> {
  const d = await db();
  if (!d) return;
  await safely('feed_events', () =>
    d.insert(schema.feedEvents).values({
      kind: event.kind,
      slug: event.slug ?? null,
      phrase: event.phrase ?? null,
      message: event.message,
      severity: event.severity,
      at: new Date(event.at),
    }),
  );
}

export async function persistProviderHealth(): Promise<void> {
  const d = await db();
  if (!d) return;
  for (const p of allProviders()) {
    const row = {
      id: p.id,
      label: p.label,
      kind: p.kind,
      status: p.status,
      configured: p.configured,
      calls: p.calls,
      failures: p.failures,
      rateLimited: p.rateLimited,
      latencyMs: p.latencyMs ?? null,
      lastError: p.lastError ?? null,
      lastOkAt: toDate(p.lastOkAt),
      updatedAt: new Date(),
    };
    await safely('provider_health', () =>
      d.insert(schema.providerHealth).values(row).onConflictDoUpdate({
        target: schema.providerHealth.id,
        set: row,
      }),
    );
  }
}

export async function startScanRun(phase: string): Promise<number | undefined> {
  const d = await db();
  if (!d) return undefined;
  try {
    const [row] = await d
      .insert(schema.scanRuns)
      .values({ phase })
      .returning({ id: schema.scanRuns.id });
    return row?.id;
  } catch (e) {
    log.warn('scan run insert failed', { error: errorMessage(e) });
    return undefined;
  }
}

export async function finishScanRun(
  id: number | undefined,
  ok: boolean,
  stats: unknown,
  error?: string,
): Promise<void> {
  if (id === undefined) return;
  const d = await db();
  if (!d) return;
  await safely('scan_runs', () =>
    d
      .update(schema.scanRuns)
      .set({ finishedAt: new Date(), ok, stats, error: error ?? null })
      .where(eq(schema.scanRuns.id, id)),
  );
}

/**
 * Rebuild in-memory state after a restart: the most recent trends plus enough
 * snapshot history for the first velocity calculation to be real rather than
 * "no baseline".
 */
export async function hydrate(): Promise<{ trends: number; snapshots: number }> {
  const d = await db();
  if (!d) return { trends: 0, snapshots: 0 };
  try {
    const rows = await d
      .select()
      .from(schema.socialTrends)
      .where(eq(schema.socialTrends.archived, false))
      .orderBy(desc(schema.socialTrends.updatedAt))
      .limit(env().MAX_ACTIVE_TRENDS);

    let snapshots = 0;
    for (const row of rows) {
      upsertCandidate({
        slug: row.slug,
        phrase: row.phrase,
        description: row.description,
        origin: row.origin ?? undefined,
        communities: row.communities,
        aliases: row.aliases,
        researcher: row.researcher,
        citations: row.citations,
        discoveredAt: row.trendDetectedAt.getTime(),
      });
      const record = getTrend(row.slug);
      if (record) {
        record.timeline = {
          trendDetectedAt: row.trendDetectedAt.getTime(),
          firstSocialSignalAt: row.firstSocialSignalAt?.getTime(),
          firstCryptoSignalAt: row.firstCryptoSignalAt?.getTime(),
          firstTokenDetectedAt: row.firstTokenDetectedAt?.getTime(),
          firstLiquidityAt: row.firstLiquidityAt?.getTime(),
          firstVolumeSpikeAt: row.firstVolumeSpikeAt?.getTime(),
          firstTokenizedChain: (row.firstTokenizedChain ?? undefined) as never,
        };
      }

      const history = await d
        .select()
        .from(schema.socialSnapshots)
        .where(eq(schema.socialSnapshots.slug, row.slug))
        .orderBy(desc(schema.socialSnapshots.capturedAt))
        .limit(3);
      for (const snap of history.reverse()) {
        recordMeasurement(row.slug, {
          window: snap.window as SocialMeasurement['window'],
          posts: snap.posts,
          uniqueAuthors: snap.uniqueAuthors,
          engagement: snap.engagement,
          cryptoPosts: snap.cryptoPosts,
          organicPosts: snap.organicPosts,
          cryptoAuthors: snap.cryptoAuthors,
          communityCounts: snap.communityCounts as SocialMeasurement['communityCounts'],
          measuredAt: snap.capturedAt.getTime(),
          source: snap.source,
        });
        snapshots += 1;
      }
    }
    log.info('hydrated from database', { trends: rows.length, snapshots });
    return { trends: rows.length, snapshots };
  } catch (e) {
    log.warn('hydrate failed', { error: errorMessage(e) });
    return { trends: 0, snapshots: 0 };
  }
}

/** Latest market sample per trend, used to seed growth after a restart. */
export async function hydrateMarketSample(slug: string, sample: MarketSample): Promise<void> {
  recordMarketSample(slug, sample);
}
