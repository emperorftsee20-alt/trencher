/**
 * GET /api/health — liveness plus a one-line verdict on the data sources.
 *
 * Returns 200 while the process itself is serving, even when providers are down:
 * a platform health check must not restart a container that is working fine and
 * honestly reporting a third-party outage. The verdict is in the body.
 */

import { boot, ok } from '@/lib/api';
import { providerHealth } from '@/pipeline/view';
import { scannerStatus } from '@/pipeline/scanner';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  boot();
  const { summary, providers, blockers } = providerHealth();
  const research = providers.filter(
    (p) => p.kind === 'social-research' || p.kind === 'social-data',
  );
  const researchUp = research.some((p) => p.status === 'HEALTHY' || p.status === 'UNKNOWN');
  const marketUp = providers.some(
    (p) =>
      (p.kind === 'market-data' || p.kind === 'token-discovery') &&
      (p.status === 'HEALTHY' || p.status === 'UNKNOWN' || p.status === 'DEGRADED'),
  );

  return ok({
    status: researchUp && marketUp ? 'operational' : researchUp || marketUp ? 'degraded' : 'blind',
    detail: researchUp
      ? marketUp
        ? 'Discovery and market data both have a usable provider.'
        : 'Discovery works but no market-data provider is usable, so tokens cannot be priced.'
      : 'No social-research provider is usable, so no new trend can be discovered.',
    scanner: scannerStatus(),
    providers: summary,
    blockers,
  });
}
