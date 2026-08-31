/**
 * `npm run scan:once`
 *
 * Runs one full discovery -> verify -> market cycle in the foreground and prints
 * the ranked result. Useful for checking the pipeline without booting Next, and
 * for a cron-driven deployment that would rather not keep a process warm.
 *
 * With no XAI_API_KEY there is nothing to discover, so this prints an empty
 * ranking and says why rather than inventing trends.
 */

import { scanOnce } from '../pipeline/scanner';
import { listEvents, listTrends } from '../store/memory';
import { rankTrends } from '../scoring/evaluate';
import { allProviders } from '../lib/health';
import { formatPct, formatUsd } from '../lib/util';
import { scoreCoverage } from '../scoring/early';

function pad(text: string, width: number): string {
  return text.length >= width ? text.slice(0, width) : text + ' '.repeat(width - text.length);
}

async function main(): Promise<void> {
  const stats = await scanOnce();
  process.stdout.write(`\nPHASES\n${JSON.stringify(stats, null, 2)}\n`);

  const evaluated = listTrends()
    .map((r) => r.evaluated)
    .filter((t): t is NonNullable<typeof t> => t !== undefined);
  const ranked = rankTrends(evaluated);

  process.stdout.write('\nRANKING\n');
  if (ranked.length === 0) {
    const research = allProviders().filter((p) => p.kind === 'social-research');
    const blocked = research.filter((p) => p.status !== 'HEALTHY');
    process.stdout.write(
      blocked.length > 0
        ? `No trends. Research providers unavailable: ${blocked
            .map((p) => `${p.id}=${p.status}`)
            .join(', ')}\n`
        : 'No trends found this cycle.\n',
    );
  } else {
    process.stdout.write(
      `${pad('SCORE', 8)}${pad('COV', 6)}${pad('STAGE', 17)}${pad('PHRASE', 30)}${pad('VELOCITY', 11)}${pad('TOKENS', 8)}LIQUIDITY\n`,
    );
    for (const trend of ranked.slice(0, 25)) {
      process.stdout.write(
        [
          pad(trend.earlyScore.total.toFixed(1), 8),
          pad(`${scoreCoverage(trend.earlyScore)}%`, 6),
          pad(trend.stage, 17),
          pad(trend.phrase, 30),
          pad(formatPct(trend.socialVelocityPct), 11),
          pad(String(trend.tokens.length), 8),
          formatUsd(trend.tokens.reduce((a, t) => a + t.totalLiquidityUsd, 0)),
        ].join('') + '\n',
      );
    }
  }

  const events = listEvents(15);
  if (events.length > 0) {
    process.stdout.write('\nFEED\n');
    for (const event of events) {
      process.stdout.write(`  [${event.severity}] ${event.message}\n`);
    }
  }

  process.stdout.write('\nPROVIDERS\n');
  for (const p of allProviders()) {
    process.stdout.write(`  ${pad(p.id, 22)}${pad(p.status, 16)}${p.lastError ?? ''}\n`);
  }
  process.exit(0);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.stack : String(e)}\n`);
  process.exit(1);
});
