/**
 * Raw history behind the percentages: every social measurement and every market
 * sample, newest first, each carrying the provider that produced it. Velocity is
 * only meaningful between two samples of the same window, so the window column
 * stays visible.
 */

import type { SocialMeasurement } from '@/lib/types';
import type { MarketSample } from '@/store/memory';
import { formatCount, formatUsd } from '@/lib/util';
import { Ago, Badge, Empty } from './ui';

export function MeasurementTable({ measurements }: { measurements: SocialMeasurement[] }) {
  if (measurements.length === 0) {
    return <Empty>No social measurement — the X API and the research provider are both unavailable.</Empty>;
  }
  const rows = [...measurements].reverse();

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead className="text-dim uppercase">
          <tr className="border-b border-line">
            <th scope="col" className="px-3 py-2 font-normal">Measured</th>
            <th scope="col" className="px-2 py-2 font-normal">Window</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Posts</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Authors</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Engagement</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Crypto posts</th>
            <th scope="col" className="px-3 py-2 font-normal">Source</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={`${m.measuredAt}:${m.source}`} className="row-hover border-b border-line">
              <td className="px-3 py-1.5 text-muted">
                <Ago at={m.measuredAt} />
              </td>
              <td className="px-2 py-1.5 text-muted">{m.window}</td>
              <td className="tabular px-2 py-1.5 text-right text-text">{formatCount(m.posts)}</td>
              <td className="tabular px-2 py-1.5 text-right text-muted">
                {formatCount(m.uniqueAuthors)}
              </td>
              <td className="tabular px-2 py-1.5 text-right text-muted">
                {formatCount(m.engagement)}
              </td>
              <td className="tabular px-2 py-1.5 text-right text-muted">
                {formatCount(m.cryptoPosts)}
              </td>
              <td className="px-3 py-1.5">
                <Badge tone={m.source.startsWith('llm:') ? 'early' : 'muted'}>{m.source}</Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MarketTable({ samples }: { samples: MarketSample[] }) {
  if (samples.length === 0) return <Empty>No market sample recorded for this trend.</Empty>;
  const rows = [...samples].reverse();

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead className="text-dim uppercase">
          <tr className="border-b border-line">
            <th scope="col" className="px-3 py-2 font-normal">Sampled</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Liquidity</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Vol 1h</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Trades 1h</th>
            <th scope="col" className="px-3 py-2 text-right font-normal">Tokens</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((sample) => (
            <tr key={sample.at} className="row-hover border-b border-line">
              <td className="px-3 py-1.5 text-muted">
                <Ago at={sample.at} />
              </td>
              <td className="tabular px-2 py-1.5 text-right text-muted">
                {formatUsd(sample.liquidityUsd)}
              </td>
              <td className="tabular px-2 py-1.5 text-right text-muted">
                {formatUsd(sample.volume1h)}
              </td>
              <td className="tabular px-2 py-1.5 text-right text-muted">
                {formatCount(sample.trades1h)}
              </td>
              <td className="tabular px-3 py-1.5 text-right text-muted">{sample.tokenCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
