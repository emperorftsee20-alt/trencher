/**
 * Score breakdown. Shows the weight each component actually carried after
 * renormalisation, and lists what could not be measured — a 72 built from three
 * components is a different claim from a 72 built from seven.
 */

import type { ScoreBreakdown } from '@/lib/types';
import { COMPONENT_LABELS, WEIGHTS, type ComponentKey } from '@/scoring/early';
import { Bar, Empty } from './ui';

function label(key: string): string {
  return COMPONENT_LABELS[key as ComponentKey] ?? key;
}

export function ScoreBars({ breakdown }: { breakdown: ScoreBreakdown }) {
  const entries = Object.entries(breakdown.components);
  if (entries.length === 0) {
    return <Empty>Nothing measurable yet — no component of the score could be computed.</Empty>;
  }

  return (
    <div className="px-3 py-2">
      <ul className="flex flex-col gap-2">
        {entries.map(([key, component]) => (
          <li key={key}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-muted">{label(key)}</span>
              <span className="tabular text-dim">
                {Math.round(component.raw)}
                <span className="text-dim"> × </span>
                {Math.round(component.weight * 100)}%
                <span className="text-text"> = {component.points.toFixed(1)}</span>
              </span>
            </div>
            <Bar pct={component.raw} tone={component.raw >= 60 ? 'ok' : 'accent'} />
          </li>
        ))}
      </ul>

      {breakdown.unavailable.length > 0 && (
        <p className="mt-3 border-t border-line pt-2 text-warn">
          Not measurable, weight redistributed:{' '}
          <span className="text-muted">
            {breakdown.unavailable
              .map((key) => `${label(key)} (${WEIGHTS[key as ComponentKey] ?? 0}%)`)
              .join(', ')}
          </span>
        </p>
      )}
    </div>
  );
}
