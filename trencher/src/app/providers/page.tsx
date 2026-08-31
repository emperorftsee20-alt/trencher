/**
 * Provider console. Every integration, whether it is configured, and what it
 * last did. This page is the answer to "why is the board empty" — the failure is
 * always named here rather than smoothed into the scores.
 */

import type { Metadata } from 'next';
import { AutoRefresh } from '@/components/AutoRefresh';
import { ProviderTable } from '@/components/ProviderTable';
import { Panel, Stat } from '@/components/ui';
import { boot } from '@/lib/api';
import { providerHealth } from '@/pipeline/view';
import { scannerStatus } from '@/pipeline/scanner';
import { ScannerPanel } from '@/components/ScannerPanel';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Providers — trencher' };

export default async function ProvidersPage() {
  boot();
  const { summary, providers, blockers } = providerHealth();
  const status = scannerStatus();

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Healthy" value={String(summary.healthy)} tone={summary.healthy > 0 ? 'ok' : 'muted'} />
        <Stat label="Degraded" value={String(summary.degraded)} tone={summary.degraded > 0 ? 'warn' : 'muted'} />
        <Stat label="Offline" value={String(summary.offline)} tone={summary.offline > 0 ? 'danger' : 'muted'} />
        <Stat label="Not configured" value={String(summary.notConfigured)} hint="no credential — never called" />
        <Stat label="Untried" value={String(summary.unknown)} hint="configured, no call yet" />
      </div>

      {blockers.length > 0 && (
        <div className="panel border-warn px-3 py-2">
          <p className="text-warn">Discovery is limited right now:</p>
          <ul className="mt-1 list-inside list-disc text-muted">
            {blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        </div>
      )}

      <Panel
        title="Providers"
        subtitle="status is derived from the last 20 calls"
        right={<AutoRefresh seconds={30} />}
      >
        <ProviderTable providers={providers} />
      </Panel>

      <Panel title="Scanner" subtitle="three phases, independent intervals">
        <ScannerPanel status={status} />
      </Panel>
    </div>
  );
}
