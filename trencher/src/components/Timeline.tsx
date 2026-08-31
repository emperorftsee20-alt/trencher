/**
 * Timeline. The lag from first social signal to first crypto signal is the number
 * this product exists to produce: it says how much head start the phrase gave.
 * Steps that have not happened are shown as pending, never as zero.
 */

import type { TrendTimeline } from '@/lib/types';
import { chainInfo } from '@/chains/registry';
import { formatAge } from '@/lib/util';
import { Ago, Badge } from './ui';

const STEPS: { key: keyof TrendTimeline; label: string }[] = [
  { key: 'trendDetectedAt', label: 'Detected' },
  { key: 'firstSocialSignalAt', label: 'First social measurement' },
  { key: 'firstCryptoSignalAt', label: 'Crypto first mentioned it' },
  { key: 'firstTokenDetectedAt', label: 'Token appeared' },
  { key: 'firstLiquidityAt', label: 'Liquidity crossed the floor' },
  { key: 'firstVolumeSpikeAt', label: 'Volume spiked' },
];

export function Timeline({ timeline }: { timeline: TrendTimeline }) {
  return (
    <div className="px-3 py-2">
      <ol className="flex flex-col gap-1">
        {STEPS.map((step) => {
          const at = timeline[step.key] as number | undefined;
          return (
            <li key={step.key} className="flex items-baseline gap-2">
              <span className={at === undefined ? 'text-dim' : 'text-accent'} aria-hidden>
                {at === undefined ? '○' : '●'}
              </span>
              <span className={at === undefined ? 'text-dim' : 'text-muted'}>{step.label}</span>
              <span className="ml-auto text-dim">
                {at === undefined ? 'pending' : <Ago at={at} />}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="mt-2 flex flex-wrap items-baseline gap-2 border-t border-line pt-2">
        <span className="text-dim uppercase">Head start</span>
        {timeline.socialToCryptoLagMs === undefined ? (
          <span className="text-muted">
            not measurable yet — crypto has not been seen discussing it
          </span>
        ) : (
          <Badge tone={timeline.socialToCryptoLagMs > 3_600_000 ? 'ok' : 'warn'}>
            {formatAge(timeline.socialToCryptoLagMs)} between culture and crypto
          </Badge>
        )}
        {timeline.firstTokenizedChain !== undefined && (
          <Badge tone="muted">first tokenized on {chainInfo(timeline.firstTokenizedChain).label}</Badge>
        )}
      </div>
    </div>
  );
}
