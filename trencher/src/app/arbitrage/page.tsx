/**
 * Spreads page. Shows the full costing, including the rows that lose money, so
 * the model can be audited: a spread that looks free at 1.2% is usually gone
 * once fees, impact on both legs, and gas are subtracted.
 *
 * This surface is analysis only. Nothing here builds, signs, or submits a
 * transaction.
 */

import type { Metadata } from 'next';
import { AutoRefresh } from '@/components/AutoRefresh';
import { ArbitrageTable } from '@/components/ArbitrageTable';
import { Panel, Stat } from '@/components/ui';
import { boot } from '@/lib/api';
import { arbitrageView } from '@/pipeline/view';
import { GAS_USD, ROUND_TRIP_FEE_PCT } from '@/scoring/arbitrage';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Spreads — trencher' };

export default async function ArbitragePage() {
  boot();
  const all = arbitrageView({ viableOnly: false });
  const viable = all.filter((signal) => signal.netEdgePct > 0);
  const best = viable[0]?.netEdgePct;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Pairs examined" value={String(all.length)} hint="tokens with ≥2 priced venues" />
        <Stat
          label="Positive edge"
          value={String(viable.length)}
          tone={viable.length > 0 ? 'ok' : 'muted'}
          hint="strictly greater than zero"
        />
        <Stat
          label="Best net edge"
          value={best === undefined ? '—' : `${best.toFixed(2)}%`}
          tone={best === undefined ? 'muted' : 'ok'}
        />
        <Stat
          label="Assumed costs"
          value={`${ROUND_TRIP_FEE_PCT}% + gas`}
          hint={`gas: ${Object.entries(GAS_USD)
            .map(([chain, usd]) => `${chain} $${usd}`)
            .join(' · ')}`}
        />
      </div>

      <Panel
        title="All spreads"
        subtitle="negative rows kept on purpose — this is the audit trail"
        right={<AutoRefresh seconds={30} />}
      >
        <ArbitrageTable signals={all} />
      </Panel>

      <p className="text-dim">
        Net edge = gross spread − round-trip fee − constant-product price impact on both legs − gas,
        sized against the shallower of the two pools. A positive number is a research signal, not a
        filled trade: depth, latency, and MEV are not modelled here.
      </p>
    </div>
  );
}
