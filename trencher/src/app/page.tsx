/**
 * The board.
 *
 * Rendered per request from the in-process store — never cached, because the
 * scanner mutates that store on its own intervals and a cached board would show
 * a trend as "emerging" long after it saturated.
 *
 * When the list is empty the page says which provider is missing instead of
 * implying the culture went quiet.
 */

import { AutoRefresh } from '@/components/AutoRefresh';
import { FilterBar, type BoardFilters } from '@/components/FilterBar';
import { FeedList } from '@/components/FeedList';
import { ScannerPanel } from '@/components/ScannerPanel';
import { StageRail } from '@/components/stage';
import { TrendTable } from '@/components/TrendTable';
import { ArbitrageTable } from '@/components/ArbitrageTable';
import { Ago, Empty, Panel, Stat } from '@/components/ui';
import { boot } from '@/lib/api';
import { formatUsd } from '@/lib/util';
import { dashboardData, filterTrends, type TrendFilter } from '@/pipeline/view';
import { STAGE_ORDER } from '@/scoring/stage';
import type { TrendStage } from '@/lib/types';

export const dynamic = 'force-dynamic';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function one(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = (raw ?? '').trim();
  return trimmed === '' ? undefined : trimmed;
}

function readFilters(params: Record<string, string | string[] | undefined>): BoardFilters {
  const stage = one(params.stage)?.toUpperCase();
  const minScore = Number.parseFloat(one(params.minScore) ?? '');
  return {
    q: one(params.q)?.slice(0, 120),
    stage: STAGE_ORDER.find((s) => s === stage),
    actionable: one(params.actionable) !== undefined,
    tokenized: one(params.tokenized) !== undefined,
    minScore: Number.isFinite(minScore) ? minScore : undefined,
  };
}

export default async function BoardPage({ searchParams }: { searchParams: SearchParams }) {
  boot();
  const filters = readFilters(await searchParams);
  const data = dashboardData();

  const filter: TrendFilter = {
    stage: filters.stage as TrendStage | undefined,
    actionable: filters.actionable,
    tokenized: filters.tokenized,
    minScore: filters.minScore,
    query: filters.q,
  };
  const filtered = filterTrends(filter);
  const isFiltered =
    filters.q !== undefined ||
    filters.stage !== undefined ||
    filters.actionable ||
    filters.tokenized ||
    filters.minScore !== undefined;

  const providers = data.providerSummary;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Trends tracked" value={String(data.totals.trends)} hint={`${data.totals.evaluated} evaluated`} />
        <Stat
          label="Actionable"
          value={String(data.totals.actionable)}
          hint="emerging → tokenized"
          tone={data.totals.actionable > 0 ? 'ok' : 'muted'}
        />
        <Stat label="With a token" value={String(data.totals.tokenized)} hint="phrase matched on chain" />
        <Stat label="Liquidity seen" value={formatUsd(data.totals.liquidityUsd)} hint="sum of matched pools" />
        <Stat
          label="Model-estimated"
          value={String(data.totals.estimatedTrends)}
          hint="social numbers from an LLM"
          tone={data.totals.estimatedTrends > 0 ? 'early' : 'muted'}
        />
        <Stat
          label="Providers"
          value={`${providers.healthy}/${providers.total}`}
          hint={`${providers.notConfigured} unconfigured · ${providers.offline} offline`}
          tone={providers.offline > 0 ? 'danger' : providers.healthy > 0 ? 'ok' : 'warn'}
        />
      </div>

      {data.blockers.length > 0 && (
        <div className="panel border-warn px-3 py-2">
          <p className="text-warn">The board is empty because its inputs are not available:</p>
          <ul className="mt-1 list-inside list-disc text-muted">
            {data.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        </div>
      )}

      <Panel
        title="Lifecycle"
        subtitle="the window is on the left"
        right={<AutoRefresh seconds={30} />}
      >
        <StageRail counts={data.stageCounts} />
      </Panel>

      <Panel title="Filters">
        <FilterBar filters={filters} />
      </Panel>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)]">
        <Panel
          title="Ranked trends"
          subtitle={
            isFiltered
              ? `${filtered.length} of ${data.items.length} shown`
              : `${data.items.length} evaluated`
          }
          right={<Ago at={data.generatedAt} prefix="as of " />}
        >
          <TrendTable items={filtered} />
          {isFiltered && filtered.length === 0 && data.items.length > 0 && (
            <Empty>No trend matches this filter — the board itself is not empty.</Empty>
          )}
        </Panel>

        <div className="flex min-w-0 flex-col gap-4">
          <Panel title="Scanner">
            <ScannerPanel status={data.scanner} />
          </Panel>
          <Panel title="Transitions" subtitle="state changes only">
            <FeedList events={data.events} limit={25} />
          </Panel>
        </div>
      </div>

      <Panel
        title="Cross-venue spreads"
        subtitle="costed estimate — nothing is traded from here"
        right={<a href="/arbitrage" className="hover:text-accent">all rows →</a>}
      >
        <ArbitrageTable signals={data.arbitrage.slice(0, 8)} />
      </Panel>
    </div>
  );
}
