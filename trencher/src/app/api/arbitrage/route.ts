/**
 * GET /api/arbitrage — cross-venue spreads on tokens already on the board.
 *
 * Analysis only: this repo never builds, signs, or submits a transaction from a
 * web request. `all=1` includes the negative-edge rows so the costing is
 * inspectable; by default only strictly-positive `netEdgePct` is returned, which
 * mirrors the profit-floor rule used by the trading engine.
 */

import { boot, boolParam, ok } from '@/lib/api';
import { arbitrageView } from '@/pipeline/view';
import { explorerForSignal } from '@/scoring/arbitrage';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  boot();
  const all = boolParam(new URL(request.url).searchParams.get('all'));
  const signals = arbitrageView({ viableOnly: !all });
  return ok({
    count: signals.length,
    viableOnly: !all,
    executable: false,
    note: 'Estimated net edge after round-trip fees, price impact on both legs, and gas. No transaction is ever built here.',
    signals: signals.map((signal) => ({ ...signal, explorer: explorerForSignal(signal) })),
  });
}
