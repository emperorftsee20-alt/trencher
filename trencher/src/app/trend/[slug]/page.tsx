/**
 * One trend, in full.
 *
 * Everything shown here is either measured or explicitly marked as missing: the
 * page's job is to let an operator disagree with the score, which is impossible
 * without the inputs, the provider names, and the citations next to it.
 */

import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { AutoRefresh } from '@/components/AutoRefresh';
import { ArbitrageTable } from '@/components/ArbitrageTable';
import { MarketTable, MeasurementTable } from '@/components/HistoryTables';
import { ScoreBars } from '@/components/ScoreBars';
import { StageBadge, StageRail } from '@/components/stage';
import { Timeline } from '@/components/Timeline';
import { TokenPanel } from '@/components/TokenPanel';
import { Ago, Badge, Bar, Delta, Empty, Panel, Stat } from '@/components/ui';
import { boot } from '@/lib/api';
import { formatCount, formatPct, formatUsd } from '@/lib/util';
import { trendDetail } from '@/pipeline/view';
import { scoreCoverage } from '@/scoring/early';
import { STAGE_ORDER } from '@/scoring/stage';
import type { TrendStage } from '@/lib/types';

export const dynamic = 'force-dynamic';

type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { slug } = await params;
  const detail = trendDetail(slug);
  return { title: detail ? `${detail.trend.phrase} — trencher` : 'Unknown trend — trencher' };
}

const CONFIRMATION_TONE = {
  STRONG: 'ok',
  MODERATE: 'warn',
  WEAK: 'muted',
  NONE: 'danger',
  UNKNOWN: 'muted',
} as const;

export default async function TrendPage({ params }: { params: Params }) {
  boot();
  const { slug } = await params;
  const detail = trendDetail(slug);
  if (!detail) notFound();

  const { trend } = detail;
  const coverage = Math.round(scoreCoverage(trend.earlyScore) * 100);
  const counts = Object.fromEntries(
    STAGE_ORDER.map((s) => [s, s === trend.stage ? 1 : 0]),
  ) as Record<TrendStage, number>;
  const confirmation = trend.onchainConfirmation;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-3">
        <Link href="/" className="text-dim hover:text-accent">
          ← board
        </Link>
        <h1 className="text-[19px] font-semibold text-text">{trend.phrase}</h1>
        <StageBadge stage={trend.stage} />
        {detail.estimated && (
          <Badge tone="early" title="Social numbers estimated by a model, not counted by the X API">
            model-estimated
          </Badge>
        )}
        <Badge tone="muted">via {trend.researcher}</Badge>
        <span className="ml-auto text-dim">
          <AutoRefresh seconds={30} />
        </span>
      </div>

      <p className="max-w-[900px] text-muted">{trend.description}</p>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat
          label="Early score"
          value={String(Math.round(trend.earlyScore.total))}
          hint={`${coverage}% of weight measurable`}
          tone={trend.earlyScore.total >= 70 ? 'ok' : trend.earlyScore.total >= 45 ? 'warn' : 'muted'}
        />
        <Stat
          label="Posts"
          value={formatCount(trend.measurement?.posts)}
          hint={trend.measurement ? `${trend.measurement.window} window` : 'not measured'}
        />
        <Stat
          label="Post velocity"
          value={formatPct(trend.socialVelocityPct, 0)}
          hint="vs previous window"
          tone={(trend.socialVelocityPct ?? 0) > 0 ? 'ok' : 'muted'}
        />
        <Stat
          label="Crypto share"
          value={
            trend.cryptoAwareness.cryptoPostPct === undefined
              ? '—'
              : `${Math.round(trend.cryptoAwareness.cryptoPostPct)}%`
          }
          hint={`${trend.cryptoAwareness.tokenCount} token(s) matched`}
          tone={(trend.cryptoAwareness.cryptoPostPct ?? 0) > 40 ? 'danger' : 'muted'}
        />
        <Stat
          label="Liquidity"
          value={formatUsd(trend.tokens.reduce((a, t) => a + t.totalLiquidityUsd, 0))}
          hint="matched pools"
        />
        <Stat
          label="Confirmation"
          value={confirmation.label}
          hint="social vs on-chain agreement"
          tone={CONFIRMATION_TONE[confirmation.label]}
        />
      </div>

      <StageRail counts={counts} active={trend.stage} />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Panel title="Score breakdown" subtitle="weights renormalised over measurable components">
          <ScoreBars breakdown={trend.earlyScore} />
        </Panel>

        <Panel title="Timeline">
          <Timeline timeline={trend.timeline} />
        </Panel>

        <Panel title="Community spread" subtitle={`score ${Math.round(trend.communitySpread.score)}/100`}>
          <div className="px-3 py-2">
            <Bar pct={trend.communitySpread.score} tone="early" />
            {Object.keys(trend.communitySpread.categories).length === 0 ? (
              <Empty>No per-community breakdown — posts were never sampled.</Empty>
            ) : (
              <ul className="mt-2 flex flex-col gap-0.5">
                {Object.entries(trend.communitySpread.categories)
                  .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
                  .map(([category, count]) => (
                    <li key={category} className="flex items-baseline gap-2">
                      <span className={category === 'crypto' ? 'text-warn' : 'text-muted'}>
                        {category}
                      </span>
                      <span className="tabular ml-auto text-dim">{count} posts</span>
                    </li>
                  ))}
              </ul>
            )}
            <dl className="tabular mt-2 flex flex-wrap gap-x-4 border-t border-line pt-2 text-dim">
              <div>
                <dt className="inline">organic </dt>
                <dd className="inline text-muted">{formatPct(trend.organicity.organicPct, 0)}</dd>
              </div>
              <div>
                <dt className="inline">shilled </dt>
                <dd className="inline text-muted">
                  {formatPct(trend.organicity.contaminationPct, 0)}
                </dd>
              </div>
              <div>
                <dt className="inline">new voices </dt>
                <dd className="inline">
                  <Delta pct={trend.authorVelocityPct} />
                </dd>
              </div>
              <div>
                <dt className="inline">engagement </dt>
                <dd className="inline">
                  <Delta pct={trend.engagementVelocityPct} />
                </dd>
              </div>
            </dl>
          </div>
        </Panel>

        <Panel title="On-chain confirmation" subtitle="does the money agree with the conversation">
          <ul className="divide-y divide-line">
            {(
              [
                ['social posts', confirmation.socialPct],
                ['volume', confirmation.volumePct],
                ['liquidity', confirmation.liquidityPct],
                ['traders', confirmation.traderPct],
              ] as const
            ).map(([label, pct]) => (
              <li key={label} className="flex items-baseline gap-2 px-3 py-1.5">
                <span className="text-muted">{label}</span>
                <span className="ml-auto">
                  <Delta pct={pct} />
                </span>
              </li>
            ))}
          </ul>
          <p className="px-3 py-2 text-dim">
            {confirmation.label === 'UNKNOWN'
              ? 'Not enough history on one side to compare — needs two samples of both.'
              : 'Percentages are change since the previous sample of the same kind.'}
          </p>
        </Panel>
      </div>

      <Panel
        title="Matched tokens"
        subtitle={`${trend.tokens.length} token(s) · confidence and risk shown per row`}
      >
        <TokenPanel tokens={trend.tokens} risks={detail.risks} />
      </Panel>

      {detail.arbitrage.length > 0 && (
        <Panel title="Spreads on these tokens" subtitle="costed estimate — nothing is traded from here">
          <ArbitrageTable signals={detail.arbitrage} />
        </Panel>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Panel
          title="Social measurements"
          subtitle="newest first"
          right={<Ago at={detail.lastVerifiedAt} prefix="verified " />}
        >
          <MeasurementTable measurements={detail.measurements} />
        </Panel>
        <Panel
          title="Market samples"
          subtitle="newest first"
          right={<Ago at={detail.lastMarketScanAt} prefix="scanned " />}
        >
          <MarketTable samples={detail.marketHistory} />
        </Panel>
      </div>

      <Panel title="Provenance" subtitle="where the claim came from">
        <div className="px-3 py-2">
          {trend.aliases.length > 0 && (
            <p className="text-dim">
              aliases searched: <span className="text-muted">{trend.aliases.join(', ')}</span>
            </p>
          )}
          {trend.communities.length > 0 && (
            <p className="text-dim">
              communities claimed: <span className="text-muted">{trend.communities.join(', ')}</span>
            </p>
          )}
          {detail.candidateCitations.length === 0 ? (
            <p className="mt-1 text-warn">
              The researcher returned no citation for this phrase — treat the description as
              unverified.
            </p>
          ) : (
            <ul className="mt-1 flex flex-col gap-0.5">
              {detail.candidateCitations.map((url) => (
                <li key={url} className="truncate">
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-accent hover:underline"
                  >
                    {url}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>
    </div>
  );
}
