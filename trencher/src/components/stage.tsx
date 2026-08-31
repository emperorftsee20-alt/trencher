/**
 * Stage presentation. The rail is the product's whole thesis in one row: the
 * window to act is on the left, and by the time a trend reaches the right it is
 * already someone else's trade.
 */

import type { TrendStage } from '@/lib/types';
import { ACTIONABLE_STAGES, STAGE_LABELS, STAGE_ORDER } from '@/scoring/stage';
import { Badge, type Tone } from './ui';

export const STAGE_TONE: Record<TrendStage, Tone> = {
  DISCOVERY: 'muted',
  EMERGING: 'early',
  CRYPTO_ENTERING: 'accent',
  TOKENIZED: 'warn',
  TRADING: 'ok',
  SATURATED: 'danger',
};

export function StageBadge({ stage }: { stage: TrendStage }) {
  return (
    <Badge
      tone={STAGE_TONE[stage]}
      title={
        ACTIONABLE_STAGES.includes(stage)
          ? 'Still actionable'
          : stage === 'SATURATED'
            ? 'Crypto owns the phrase — too late'
            : 'Not yet actionable'
      }
    >
      {STAGE_LABELS[stage]}
    </Badge>
  );
}

export function StageRail({
  counts,
  active,
}: {
  counts: Record<TrendStage, number>;
  active?: TrendStage;
}) {
  const total = STAGE_ORDER.reduce((a, s) => a + (counts[s] ?? 0), 0);
  return (
    <ol className="flex flex-wrap gap-2 px-3 py-3">
      {STAGE_ORDER.map((stage) => {
        const count = counts[stage] ?? 0;
        const share = total === 0 ? 0 : (count / total) * 100;
        const isActive = active === stage;
        return (
          <li
            key={stage}
            className={`min-w-[124px] flex-1 rounded border px-2 py-1 ${
              isActive ? 'border-accent bg-panel2' : 'border-line'
            }`}
            aria-current={isActive ? 'step' : undefined}
          >
            <div className="flex items-baseline justify-between gap-2">
              <StageBadge stage={stage} />
              <span className="tabular text-text">{count}</span>
            </div>
            <div className="mt-1 h-[3px] w-full overflow-hidden rounded bg-panel2" aria-hidden>
              <div
                className="h-full"
                style={{
                  width: `${share}%`,
                  background: `var(--${
                    STAGE_TONE[stage] === 'muted' ? 'dim' : STAGE_TONE[stage]
                  })`,
                }}
              />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
