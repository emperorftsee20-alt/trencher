/**
 * Provider health. The point of this panel is that the dashboard can never look
 * confident while its inputs are missing: NOT_CONFIGURED names the variable to
 * set, OFFLINE shows the last error verbatim.
 */

import type { ProviderRecord, ProviderStatus } from '@/lib/health';
import { Ago, Badge, Empty, type Tone } from './ui';

const STATUS_TONE: Record<ProviderStatus, Tone> = {
  HEALTHY: 'ok',
  DEGRADED: 'warn',
  OFFLINE: 'danger',
  NOT_CONFIGURED: 'muted',
  UNKNOWN: 'muted',
};

/** Last 20 outcomes, oldest left. Failures are what the eye should catch. */
function Sparkline({ window }: { window: boolean[] }) {
  if (window.length === 0) return <span className="text-dim">no calls yet</span>;
  return (
    <span className="tabular" aria-label={`${window.filter((ok) => !ok).length} of last ${window.length} calls failed`}>
      {window.map((ok, i) => (
        <span key={i} className={ok ? 'text-ok' : 'text-danger'}>
          {ok ? '▪' : '▫'}
        </span>
      ))}
    </span>
  );
}

export function ProviderTable({ providers }: { providers: ProviderRecord[] }) {
  if (providers.length === 0) return <Empty>No provider has registered yet.</Empty>;

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead className="text-dim uppercase">
          <tr className="border-b border-line">
            <th scope="col" className="px-3 py-2 font-normal">Provider</th>
            <th scope="col" className="px-2 py-2 font-normal">Kind</th>
            <th scope="col" className="px-2 py-2 font-normal">Status</th>
            <th scope="col" className="px-2 py-2 font-normal">Recent</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Calls</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Fails</th>
            <th scope="col" className="px-2 py-2 text-right font-normal">Latency</th>
            <th scope="col" className="px-3 py-2 text-right font-normal">Last ok</th>
          </tr>
        </thead>
        <tbody>
          {providers.map((provider) => (
            <tr key={provider.id} className="row-hover border-b border-line align-top">
              <td className="px-3 py-2">
                <div className="text-text">{provider.label}</div>
                {(provider.note ?? provider.lastError) !== undefined && (
                  <p className="max-w-[520px] text-dim">
                    {provider.status === 'OFFLINE' && provider.lastError
                      ? provider.lastError
                      : provider.note}
                  </p>
                )}
              </td>
              <td className="px-2 py-2 text-muted">{provider.kind}</td>
              <td className="px-2 py-2">
                <Badge tone={STATUS_TONE[provider.status]}>{provider.status}</Badge>
              </td>
              <td className="px-2 py-2">
                <Sparkline window={provider.window} />
              </td>
              <td className="tabular px-2 py-2 text-right text-muted">{provider.calls}</td>
              <td
                className={`tabular px-2 py-2 text-right ${provider.failures > 0 ? 'text-warn' : 'text-muted'}`}
              >
                {provider.failures}
                {provider.rateLimited > 0 ? ` (${provider.rateLimited} 429)` : ''}
              </td>
              <td className="tabular px-2 py-2 text-right text-muted">
                {provider.latencyMs === undefined ? '—' : `${Math.round(provider.latencyMs)}ms`}
              </td>
              <td className="px-3 py-2 text-right text-dim">
                <Ago at={provider.lastOkAt} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
