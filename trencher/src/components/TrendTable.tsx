/**
 * The ranked board. One row per trend, sorted by early score with the least
 * crypto-aware first on ties — the ordering the thesis implies.
 *
 * Two columns exist purely to stop the score being read as truth: `cov` is the
 * share of the score's weight that was actually measurable, and the `est` badge
 * marks a row whose social numbers came from a model rather than the X API.
 */

import Link from 'next/link';
import type { TrendListItem } from '@/pipeline/view';
import { scoreCoverage } from '@/scoring/early';
import { formatCount, formatUsd } from '@/lib/util';
import { StageBadge } from './stage';
import { Ago, Badge, Bar, Delta, Empty } from './ui';

function scoreTone(total: number) {
  return total >= 70 ? 'ok' : total >= 45 ? 'warn' : 'muted';
}

export function TrendTable({ items }: { items: TrendListItem[] }) {
  if (items.length === 0) return <Empty>No trend has been evaluated yet.</Empty>;

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead className="text-dim uppercase">
          <tr className="border-b border-line">
            <th scope="col" className="px-3 py-2 font-normal">
              Score
            </th>
            <th scope="col" className="px-2 py-2 font-normal" title="Weight coverage of the score">
              Cov
            </th>
            <th scope="col" className="px-2 py-2 font-normal">
              Stage
            </th>
            <th scope="col" className="px-2 py-2 font-normal">
              Phrase
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal" title="Posts vs previous window">
              Posts Δ
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal">
              Posts
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal" title="Community spread 0–100">
              Spread
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal" title="Crypto share of the conversation">
              Crypto
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal">
              Tokens
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal">
              Liquidity
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal">
              Vol 1h
            </th>
            <th scope="col" className="px-3 py-2 text-right font-normal">
              Updated
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map(({ trend, estimated, liquidityUsd, volume1h }) => {
            const total = Math.round(trend.earlyScore.total);
            const coverage = Math.round(scoreCoverage(trend.earlyScore) * 100);
            return (
              <tr key={trend.slug} className="row-hover border-b border-line align-top">
                <td className="w-[86px] px-3 py-2">
                  <div className={`tabular ${scoreTone(total) === 'ok' ? 'text-ok' : scoreTone(total) === 'warn' ? 'text-warn' : 'text-muted'}`}>
                    {total}
                  </div>
                  <Bar pct={total} tone={scoreTone(total)} />
                </td>
                <td
                  className={`tabular px-2 py-2 ${coverage < 60 ? 'text-warn' : 'text-muted'}`}
                  title={
                    trend.earlyScore.unavailable.length > 0
                      ? `Missing: ${trend.earlyScore.unavailable.join(', ')}`
                      : 'Every component measurable'
                  }
                >
                  {coverage}%
                </td>
                <td className="px-2 py-2">
                  <StageBadge stage={trend.stage} />
                </td>
                <td className="max-w-[420px] px-2 py-2">
                  <div className="flex flex-wrap items-baseline gap-2">
                    <Link href={`/trend/${trend.slug}`} className="text-text hover:text-accent">
                      {trend.phrase}
                    </Link>
                    {estimated && (
                      <Badge tone="early" title="Social numbers estimated by a model, not counted by the X API">
                        est
                      </Badge>
                    )}
                  </div>
                  <p className="line-clamp-2 text-dim">{trend.description}</p>
                </td>
                <td className="px-2 py-2 text-right">
                  <Delta pct={trend.socialVelocityPct} />
                </td>
                <td className="tabular px-2 py-2 text-right text-muted">
                  {formatCount(trend.measurement?.posts)}
                </td>
                <td className="tabular px-2 py-2 text-right text-muted">
                  {trend.measurement ? Math.round(trend.communitySpread.score) : '—'}
                </td>
                <td className="tabular px-2 py-2 text-right text-muted">
                  {trend.cryptoAwareness.cryptoPostPct === undefined
                    ? '—'
                    : `${Math.round(trend.cryptoAwareness.cryptoPostPct)}%`}
                </td>
                <td className="tabular px-2 py-2 text-right text-muted">{trend.tokens.length}</td>
                <td className="tabular px-2 py-2 text-right text-muted">
                  {liquidityUsd === 0 ? '—' : formatUsd(liquidityUsd)}
                </td>
                <td className="tabular px-2 py-2 text-right text-muted">
                  {volume1h === 0 ? '—' : formatUsd(volume1h)}
                </td>
                <td className="px-3 py-2 text-right text-dim">
                  <Ago at={trend.updatedAt} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
