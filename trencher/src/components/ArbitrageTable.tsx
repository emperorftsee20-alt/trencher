/**
 * Cross-venue spreads, as costed analysis. `net` is the spread after round-trip
 * fees, price impact on both legs, and gas; only strictly-positive rows are
 * "viable", and even those are a research signal — nothing here can trade.
 */

import type { ArbitrageSignal } from '@/lib/types';
import { formatPct, formatUsd, shortAddress } from '@/lib/util';
import { chainInfo, tokenExplorerUrl } from '@/chains/registry';
import { Empty } from './ui';

export function ArbitrageTable({ signals }: { signals: ArbitrageSignal[] }) {
  if (signals.length === 0) {
    return <Empty>No positive-edge spread on any token currently on the board.</Empty>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead className="text-dim uppercase">
          <tr className="border-b border-line">
            <th scope="col" className="px-3 py-2 font-normal">Token</th>
            <th scope="col" className="px-2 py-2 font-normal">Chain</th>
            <th scope="col" className="px-2 py-2 font-normal">Buy on</th>
            <th scope="col" className="px-2 py-2 font-normal">Sell on</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Spread</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Net edge</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Limiting liq.</th>
            <th scope="col" className="px-3 py-2 font-normal">Costing</th>
          </tr>
        </thead>
        <tbody>
          {signals.map((signal) => (
            <tr
              key={`${signal.chain}:${signal.address}:${signal.cheapDex}:${signal.richDex}`}
              className="row-hover border-b border-line align-top"
            >
              <td className="px-3 py-2">
                <a
                  href={tokenExplorerUrl(signal.chain, signal.address)}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-text hover:text-accent"
                >
                  {signal.symbol}
                </a>
                <div className="text-dim">{shortAddress(signal.address)}</div>
              </td>
              <td className="px-2 py-2 text-muted">{chainInfo(signal.chain).label}</td>
              <td className="px-2 py-2 text-muted">
                {signal.cheapDex}
                <div className="tabular text-dim">{formatUsd(signal.cheapPriceUsd)}</div>
              </td>
              <td className="px-2 py-2 text-muted">
                {signal.richDex}
                <div className="tabular text-dim">{formatUsd(signal.richPriceUsd)}</div>
              </td>
              <td className="tabular px-2 py-2 text-right text-muted">
                {formatPct(signal.spreadPct, 2)}
              </td>
              <td
                className={`tabular px-2 py-2 text-right ${signal.netEdgePct > 0 ? 'text-ok' : 'text-danger'}`}
              >
                {formatPct(signal.netEdgePct, 2)}
              </td>
              <td className="tabular px-2 py-2 text-right text-muted">
                {formatUsd(signal.limitingLiquidityUsd)}
              </td>
              <td className="max-w-[420px] px-3 py-2 text-dim">{signal.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
