/**
 * Scanner state. Three phases run on independent intervals, so one stuck phase
 * must be visible without reading logs: a phase that has never finished, or
 * whose last run threw, is called out rather than averaged away.
 */

import type { ScannerStatus, Phase } from '@/pipeline/scanner';
import { Ago, Badge, Empty } from './ui';

const PHASES: Phase[] = ['discovery', 'verify', 'market'];

const PHASE_NOTE: Record<Phase, string> = {
  discovery: 'asks the research provider what is spreading',
  verify: 'counts the conversation with the X API',
  market: 'prices any token matched to the phrase',
};

export function ScannerPanel({ status }: { status: ScannerStatus }) {
  if (!status.enabled) {
    return <Empty>Scanner disabled by SCANNER_ENABLED=0 — the API serves whatever is stored.</Empty>;
  }

  return (
    <ul className="divide-y divide-line">
      {PHASES.map((phase) => {
        const state = status.phases[phase];
        const failed = state.lastError !== undefined;
        return (
          <li key={phase} className="px-3 py-2">
            <div className="flex items-baseline gap-2">
              <span className="text-text uppercase">{phase}</span>
              {state.running ? (
                <Badge tone="accent">running</Badge>
              ) : failed ? (
                <Badge tone="danger">failed</Badge>
              ) : state.runs === 0 ? (
                <Badge tone="muted">pending</Badge>
              ) : (
                <Badge tone="ok">idle</Badge>
              )}
              <span className="ml-auto text-dim">every {status.intervals[phase]}s</span>
            </div>
            <div className="flex flex-wrap gap-x-4 text-dim">
              <span>{state.runs} runs</span>
              <span>
                last <Ago at={state.lastFinishedAt} />
              </span>
              {state.lastDurationMs !== undefined && (
                <span className="tabular">{(state.lastDurationMs / 1000).toFixed(1)}s</span>
              )}
            </div>
            {state.lastStats !== undefined && Object.keys(state.lastStats).length > 0 && (
              <div className="tabular flex flex-wrap gap-x-3 text-muted">
                {Object.entries(state.lastStats).map(([key, value]) => (
                  <span key={key}>
                    {key}=<span className="text-text">{value}</span>
                  </span>
                ))}
              </div>
            )}
            {failed ? (
              <p className="text-danger">{state.lastError}</p>
            ) : (
              <p className="text-dim">{PHASE_NOTE[phase]}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
